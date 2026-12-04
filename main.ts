// Nonogram solver for the make.fun bounty "Build the best nonogram solver, 2 December 2026".
// Self-written, no dependencies, plain JavaScript in a .ts file (runs on Node 22's type stripping).
//
// How it works:
//   1. Exact line solving by forward/backward placement DP: for one line (a row or a column)
//      with its clue blocks, every cell is classified as forced-filled, forced-empty, or
//      still unknown, from the placements that are consistent with the cells already known.
//   2. Propagation: line solving is repeated over the dirty rows and columns until nothing
//      changes, a contradiction is found, or the grid is solved. Only lines touched by a
//      change are re-solved, so a search node costs a handful of line solves, not a full pass.
//   3. Probing at the root (only for hard puzzles): every unknown cell is tried
//      both ways with propagation on a copy. A value that contradicts fixes the
//      cell to the other value (adopting the surviving trial's whole grid); when
//      neither value contradicts, the cells both trials agree on are fixed.
//      This collapses medium puzzles from ~1,800 unknowns to a few dozen.
//   4. Depth-first search: when propagation stalls, branch on a whole line when
//      some line has few consistent placements (enumerate them, fix the whole line
//      per branch); otherwise branch on the first unknown cell of the most
//      constrained line, filled first, and propagate again at every node. A work
//      budget (counted in line solves, never wall-clock time) bounds the search;
//      if it runs out, the partial grid is answered with its unknowns left empty,
//      which is a well-formed answer that simply earns nothing for that puzzle.
// Deterministic: the search is driven only by fixed work budgets, so the same input
// always produces byte-identical output. No Math.random and no environment values are
// read except the input/output directory overrides the harness sets; Date.now is used
// only for the stderr timing summary, never for any decision.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------- puzzle parsing ----------

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

// ---------- line solver ----------
// Scratch buffers reused across line solves, sized for the longest line in the puzzle.
function makeLineWork(maxL, maxK) {
  return {
    fwd: new Uint8Array((maxK + 1) * (maxL + 1)),
    bwd: new Uint8Array((maxK + 1) * (maxL + 2)),
    emptyBefore: new Int32Array(maxL + 1),
    filledBefore: new Int32Array(maxL + 1),
    canEmpty: new Uint8Array(maxL),
    diff: new Int32Array(maxL + 1),
    cnt: new Int32Array((maxK + 1) * (maxL + 1)),
  };
}

// Solve one line: `line` holds UNKNOWN/FILLED/EMPTY, `clue` the block lengths.
// `out` receives the forced values (UNKNOWN where a cell is still free).
// Returns false when no placement of the clue is consistent with the line.
function solveLine(line, clue, out, w) {
  const L = line.length;
  const k = clue.length;
  const W1 = L + 1;
  const W2 = L + 2;
  const { fwd, bwd, emptyBefore, filledBefore, canEmpty, diff } = w;

  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;

  // Boundary entries the recurrences below never write but do read: no blocks fit in
  // zero cells, and no blocks can remain after the last cell. They must be zero, not
  // whatever a previous, different-length line left in the reused scratch.
  for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
  for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;

  // fwd[j][i]: blocks 0..j-1 can be placed inside [0, i).
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (fwd[base + i - 1] === 1 && line[i - 1] !== FILLED) ok = 1; // cell i-1 empty
      const s = i - len;
      if (s >= 0 && noEmpty(s, i)) {
        if (j === 1) {
          if (fwd[s] === 1) ok = 1; // first block, everything before it non-filled
        } else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1) {
          ok = 1; // earlier blocks end before the separator cell s-1
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // bwd[j][i]: blocks j..k-1 can be placed inside [i, L).
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwd[base + i + 1] === 1) ok = 1; // cell i empty
      const e = i + len;
      if (e <= L && noEmpty(i, e)) {
        if (j === k - 1) {
          if (bwd[k * W2 + e] === 1) ok = 1; // last block, everything after it non-filled
        } else if (e < L && line[e] !== FILLED && bwd[next + e + 1] === 1) {
          ok = 1; // later blocks start after the separator cell e
        }
      }
      bwd[base + i] = ok;
    }
  }

  // A cell can be empty when some split of the blocks puts it between two blocks.
  for (let c = 0; c < L; c++) {
    let ce = 0;
    if (line[c] !== FILLED) {
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
          ce = 1;
          break;
        }
      }
    }
    canEmpty[c] = ce;
  }

  // Mark every cell covered by at least one consistent placement of some block.
  diff.fill(0);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      let left;
      if (j === 0) left = fwd[s] === 1;
      else left = s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      let right;
      if (j === k - 1) right = bwd[k * W2 + e] === 1;
      else right = e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      diff[s]++;
      diff[e]--;
    }
  }

  let run = 0;
  for (let c = 0; c < L; c++) {
    run += diff[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// ---------- propagation ----------
// The solver state is just the grid plus dirty flags; the scratch workspace is shared
// (only one propagation runs at a time, so sharing is safe) and never copied.
function makeWorkspace(puzzle) {
  const { width: W, height: H } = puzzle;
  let maxK = 0;
  for (const c of puzzle.rows) if (c.length > maxK) maxK = c.length;
  for (const c of puzzle.cols) if (c.length > maxK) maxK = c.length;
  return {
    lineWork: makeLineWork(Math.max(W, H), maxK),
    rowBuf: new Int8Array(W),
    colBuf: new Int8Array(H),
    rowOut: new Int8Array(W),
    colOut: new Int8Array(H),
  };
}

function makeState(puzzle) {
  const { width: W, height: H } = puzzle;
  return {
    puzzle,
    grid: new Int8Array(W * H),
    dirtyRows: new Uint8Array(H).fill(1),
    dirtyCols: new Uint8Array(W).fill(1),
    work: 0,
  };
}

function cloneState(st) {
  return {
    puzzle: st.puzzle,
    grid: new Int8Array(st.grid),
    dirtyRows: new Uint8Array(st.dirtyRows),
    dirtyCols: new Uint8Array(st.dirtyCols),
    work: st.work,
  };
}

// Run line solving over the dirty rows and columns until nothing changes.
// Returns 'solved', 'stuck', or 'contradiction'. `budget` caps the line solves.
function propagate(st, ws, budget) {
  const { puzzle, grid } = st;
  const { width: W, height: H } = puzzle;
  let unknown = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknown++;
  if (unknown === 0) return 'solved';
  let progress = true;
  while (progress) {
    progress = false;
    for (let y = 0; y < H; y++) {
      if (st.dirtyRows[y] !== 1) continue;
      st.dirtyRows[y] = 0;
      if (st.work >= budget) return 'stuck';
      const base = y * W;
      ws.rowBuf.set(grid.subarray(base, base + W));
      st.work++;
      if (!solveLine(ws.rowBuf, puzzle.rows[y], ws.rowOut, ws.lineWork)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        const v = ws.rowOut[x];
        if (v !== UNKNOWN && v !== grid[base + x]) {
          grid[base + x] = v;
          st.dirtyCols[x] = 1;
          unknown--;
          progress = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (st.dirtyCols[x] !== 1) continue;
      st.dirtyCols[x] = 0;
      if (st.work >= budget) return 'stuck';
      for (let y = 0; y < H; y++) ws.colBuf[y] = grid[y * W + x];
      st.work++;
      if (!solveLine(ws.colBuf, puzzle.cols[x], ws.colOut, ws.lineWork)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        const v = ws.colOut[y];
        if (v !== UNKNOWN && v !== grid[y * W + x]) {
          grid[y * W + x] = v;
          st.dirtyRows[y] = 1;
          unknown--;
          progress = true;
        }
      }
    }
  }
  return unknown === 0 ? 'solved' : 'stuck';
}

// ---------- probing ----------
// Full probing at the root: every unknown cell is tried both ways with
// propagation on a copy. A value that contradicts fixes the cell to the other
// value, adopting the surviving trial's whole grid (propagation in that trial
// may have settled more cells). When neither value contradicts, the cells both
// trials agree on are fixed. Repeats until a full pass moves nothing.
// Callers guarantee the grid is already propagated to a fixpoint on entry.
// Returns 'solved', 'stuck', or 'contradiction'. `budget` caps the line solves.
function probeAll(st, ws, budget) {
  const { grid } = st;
  const { width: W } = st.puzzle;
  let moved = true;
  let passes = 0;
  while (moved && passes < 8) {
    moved = false;
    passes++;
    for (let pos = 0; pos < grid.length; pos++) {
      if (grid[pos] !== UNKNOWN) continue;
      if (st.work >= budget) return 'stuck';
      const y = (pos / W) | 0;
      const x = pos % W;
      let trialF = null;
      let trialE = null;
      let sF = 'stuck';
      let sE = 'stuck';
      {
        const t = cloneState(st);
        t.grid[pos] = FILLED;
        t.dirtyRows[y] = 1;
        t.dirtyCols[x] = 1;
        t.work = st.work;
        sF = propagate(t, ws, budget);
        st.work = t.work;
        if (sF === 'solved') {
          st.grid.set(t.grid);
          return 'solved';
        }
        if (sF === 'stuck') trialF = t;
      }
      if (st.work >= budget) return 'stuck';
      {
        const t = cloneState(st);
        t.grid[pos] = EMPTY;
        t.dirtyRows[y] = 1;
        t.dirtyCols[x] = 1;
        t.work = st.work;
        sE = propagate(t, ws, budget);
        st.work = t.work;
        if (sE === 'solved') {
          st.grid.set(t.grid);
          return 'solved';
        }
        if (sE === 'stuck') trialE = t;
      }
      // A trial that stopped on the budget may not be at a fixpoint, so its
      // grid must not be adopted; bail out instead.
      if (st.work >= budget) return 'stuck';
      if (sF === 'contradiction' && sE === 'contradiction') return 'contradiction';
      if (sF === 'contradiction') {
        // FILLED is impossible: the EMPTY trial's grid is fully propagated
        // and consistent, so adopt it wholesale.
        st.grid.set(trialE.grid);
        moved = true;
        continue;
      }
      if (sE === 'contradiction') {
        st.grid.set(trialF.grid);
        moved = true;
        continue;
      }
      // Both values are possible: fix every cell the two trials agree on.
      let agreed = false;
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNKNOWN && trialF.grid[i] !== UNKNOWN && trialF.grid[i] === trialE.grid[i]) {
          grid[i] = trialF.grid[i];
          st.dirtyRows[(i / W) | 0] = 1;
          st.dirtyCols[i % W] = 1;
          agreed = true;
        }
      }
      if (agreed) {
        moved = true;
        const s = propagate(st, ws, budget);
        if (s !== 'stuck') return s;
      }
      if (st.work >= budget) return 'stuck';
    }
  }
  return propagate(st, ws, budget);
}

// ---------- placement counting / enumeration ----------
// Count the placements of `clue` in `line` consistent with the known cells, capped at
// `limit` (returns limit+1 when there are more). Uses the same prefix sums as the line
// solver; `cnt` is a reused (maxK+1) x (maxL+1) table of capped counts.
function countPlacements(line, clue, w, limit) {
  const L = line.length;
  const k = clue.length;
  const W1 = L + 1;
  const { emptyBefore, filledBefore } = w;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;
  const cnt = w.cnt;
  const cap = limit + 1;
  for (let i = 0; i <= L; i++) cnt[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let c = 0;
      if (line[i - 1] !== FILLED) c += cnt[base + i - 1];
      const s = i - len;
      if (s >= 0 && noEmpty(s, i)) {
        if (j === 1) c += cnt[s];
        else if (s >= 1 && line[s - 1] !== FILLED) c += cnt[prev + s - 1];
      }
      cnt[base + i] = c > cap ? cap : c;
    }
  }
  return cnt[k * W1 + L];
}

// Enumerate up to `limit` placements of `clue` in `line` consistent with the known
// cells. Each placement is an Int8Array of FILLED/EMPTY of length L, in fixed order.
function enumeratePlacements(line, clue, limit) {
  const L = line.length;
  const k = clue.length;
  const out = [];
  const cells = new Int8Array(L);
  // suffixMin[j] = minimum cells needed for blocks j..k-1 (blocks + separators).
  const suffixMin = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) suffixMin[j] = suffixMin[j + 1] + clue[j] + (j < k - 1 ? 1 : 0);
  function rec(j, pos) {
    if (out.length >= limit) return;
    if (j === k) {
      for (let i = pos; i < L; i++) {
        if (line[i] === FILLED) return;
        cells[i] = EMPTY;
      }
      out.push(new Int8Array(cells));
      return;
    }
    const len = clue[j];
    const maxS = L - suffixMin[j];
    for (let s = pos; s <= maxS; s++) {
      let ok = true;
      for (let i = pos; i < s; i++) {
        if (line[i] === FILLED) {
          ok = false;
          break;
        }
      }
      if (!ok) break; // moving s right only adds more forced-empty cells before the block
      for (let i = s; i < s + len; i++) {
        if (line[i] === EMPTY) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      if (j < k - 1 && (s + len >= L || line[s + len] === FILLED)) continue;
      for (let i = pos; i < s; i++) cells[i] = EMPTY;
      for (let i = s; i < s + len; i++) cells[i] = FILLED;
      if (j < k - 1) cells[s + len] = EMPTY;
      rec(j + 1, s + len + (j < k - 1 ? 1 : 0));
      if (out.length >= limit) return;
    }
  }
  rec(0, 0);
  return out;
}

// ---------- depth-first search ----------
// Branch on the first unknown cell of the most constrained line; filled first.
function branchCell(st) {
  const { puzzle, grid } = st;
  const { width: W, height: H } = puzzle;
  let bestPos = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        if (first === -1) first = y * W + x;
        n++;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      bestPos = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        if (first === -1) first = y * W + x;
        n++;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      bestPos = first;
    }
  }
  return bestPos;
}

function dfs(st, ws, budget, nodes) {
  const status = propagate(st, ws, budget);
  if (status === 'solved') return true;
  if (status === 'contradiction') return false;
  if (st.work >= budget) return false;
  nodes.count++;
  if (nodes.count > nodes.limit) return false;
  const { puzzle, grid } = st;
  const { width: W, height: H } = puzzle;
  // Branch on a whole line: pick the row or column with the fewest consistent
  // placements (capped). A placement fixes the entire line at once, so the tree
  // is far shallower than branching on one cell. Counting placements is only
  // worth it for lines with few unknowns; a line with many unknowns has far
  // more placements than the cap, so it is skipped without counting.
  const PLACEMENT_CAP = 64;
  const PLACEMENT_MAX_UNKNOWN = 12;
  let bestKind = -1; // 0 = row, 1 = col
  let bestIdx = -1;
  let bestCount = PLACEMENT_CAP + 1;
  for (let y = 0; y < H; y++) {
    let unknown = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) unknown++;
    if (unknown === 0 || unknown > PLACEMENT_MAX_UNKNOWN) continue;
    ws.rowBuf.set(grid.subarray(y * W, y * W + W));
    const c = countPlacements(ws.rowBuf, puzzle.rows[y], ws.lineWork, PLACEMENT_CAP);
    if (c > 1 && c < bestCount) {
      bestCount = c;
      bestKind = 0;
      bestIdx = y;
    }
  }
  for (let x = 0; x < W; x++) {
    let unknown = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) unknown++;
    if (unknown === 0 || unknown > PLACEMENT_MAX_UNKNOWN) continue;
    for (let y = 0; y < H; y++) ws.colBuf[y] = grid[y * W + x];
    const c = countPlacements(ws.colBuf, puzzle.cols[x], ws.lineWork, PLACEMENT_CAP);
    if (c > 1 && c < bestCount) {
      bestCount = c;
      bestKind = 1;
      bestIdx = x;
    }
  }
  if (bestKind !== -1) {
    let line;
    let clue;
    if (bestKind === 0) {
      line = grid.subarray(bestIdx * W, bestIdx * W + W);
      clue = puzzle.rows[bestIdx];
    } else {
      for (let y = 0; y < H; y++) ws.colBuf[y] = grid[y * W + bestIdx];
      line = ws.colBuf;
      clue = puzzle.cols[bestIdx];
    }
    const placements = enumeratePlacements(line, clue, bestCount);
    for (const p of placements) {
      const child = cloneState(st);
      if (bestKind === 0) {
        for (let x = 0; x < W; x++) {
          if (child.grid[bestIdx * W + x] !== p[x]) {
            child.grid[bestIdx * W + x] = p[x];
            child.dirtyCols[x] = 1;
          }
        }
        child.dirtyRows[bestIdx] = 1;
      } else {
        for (let y = 0; y < H; y++) {
          if (child.grid[y * W + bestIdx] !== p[y]) {
            child.grid[y * W + bestIdx] = p[y];
            child.dirtyRows[y] = 1;
          }
        }
        child.dirtyCols[bestIdx] = 1;
      }
      child.work = st.work;
      if (dfs(child, ws, budget, nodes)) {
        st.grid.set(child.grid);
        st.work = child.work;
        return true;
      }
      st.work = child.work;
      if (st.work >= budget) return false;
    }
    return false;
  }
  // No line has few placements: fall back to branching on a single cell.
  const pos = branchCell(st);
  if (pos === -1) return true;
  for (const value of [FILLED, EMPTY]) {
    const child = cloneState(st);
    child.grid[pos] = value;
    child.dirtyRows[(pos / W) | 0] = 1;
    child.dirtyCols[pos % W] = 1;
    child.work = st.work;
    if (dfs(child, ws, budget, nodes)) {
      st.grid.set(child.grid);
      st.work = child.work;
      return true;
    }
    st.work = child.work;
  }
  return false;
}

// ---------- per-puzzle driver ----------

function solvePuzzle(puzzle, budget) {
  const ws = makeWorkspace(puzzle);
  const st = makeState(puzzle);
  let status = propagate(st, ws, budget);
  if (status === 'solved') return { grid: st.grid, solved: true, work: st.work, nodes: 0 };
  if (status === 'contradiction') return { grid: st.grid, solved: false, work: st.work, nodes: 0 };
  // Hard puzzles (many cells left after propagation) get full probing first;
  // easy ones go straight to search, where a handful of nodes finish them.
  let unknown = 0;
  for (let i = 0; i < st.grid.length; i++) if (st.grid[i] === UNKNOWN) unknown++;
  if (unknown > 60) {
    status = probeAll(st, ws, budget);
    if (status === 'solved') return { grid: st.grid, solved: true, work: st.work, nodes: 0 };
    if (status === 'contradiction') return { grid: st.grid, solved: false, work: st.work, nodes: 0 };
  }
  const nodes = { count: 0, limit: 200000 };
  const ok = dfs(st, ws, budget, nodes);
  return { grid: st.grid, solved: ok, work: st.work, nodes: nodes.count };
}

function gridText(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const lines = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    for (let x = 0; x < W; x++) row += grid[y * W + x] === FILLED ? '#' : '.';
    lines.push(row);
  }
  return lines.join('\n') + '\n';
}

// ---------- main ----------

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ids = readdirSync(INPUT).sort();
const puzzles = ids.map((id) => ({ id, puzzle: parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8')) }));
let totalWork = 0;
const summary = [];
for (const { id, puzzle } of puzzles) {
  // Tiered work budget (line solves): small puzzles finish in a few hundred
  // solves, medium ones need a big probing budget (collapsing ones take up to
  // ~75k), large ones get 110k — enough for the occasional large puzzle that
  // collapses under probing (~96k), while the whole set's worst-case work
  // stays far inside the 60-second wall.
  const side = Math.max(puzzle.width, puzzle.height);
  const budget = side <= 30 ? 10000 : side <= 50 ? 120000 : 110000;
  const t0 = Date.now();
  const { grid, solved, work, nodes } = solvePuzzle(puzzle, budget);
  const ms = Date.now() - t0;
  totalWork += work;
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), gridText(puzzle, grid));
  summary.push(`${id} ${puzzle.width}x${puzzle.height} ${solved ? 'SOLVED' : 'unsolved'} work=${work} nodes=${nodes} ${ms}ms`);
}
console.error(summary.join('\n'));
console.error(`total work=${totalWork}`);
