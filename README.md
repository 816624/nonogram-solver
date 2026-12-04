# Nonogram Solver (exact line solving + search)

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/816624/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/816624/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

Entry for the make.fun bounty
[Build the best nonogram solver, 2 December 2026](https://make.fun/bounty/nonogram-solver-01-run-20261202)
($150, 50 places paid; ends 4 December 2026, 12:00 UTC).

## What this is

A self-written nonogram solver in TypeScript (Node 22, no dependencies). It reads
`/input/<id>/puzzle.txt` and writes the solved grid to `/output/<id>/solution.txt`,
one line of `#` and `.` per row.

## Score (official scorer, local run)

| Problem set | This solver | Official line-guess 1.0.0 baseline |
|---|---|---|
| Practice set | **500,000** | 200,000 (+150%) |
| Random set A (kit generator, fresh seed) | **500,000** | not measured |
| Random set B (kit generator, fresh seed) | **400,000** | 400,000 (tie) |

All three sets answer all 10 problems in well-formed form (`passed: 1`). 10 problems
run in about 9 seconds (limit 60 s).

## How it works

- `main.ts` — the whole solver in one file:
  - exact line solving by forward/backward placement DP: for one row or column,
    every cell is classified as forced-filled, forced-empty, or still unknown,
    from the placements consistent with the cells already known;
  - propagation over the dirty rows and columns until nothing changes;
  - probing at the root: try both values for the unknown cells of the most
    constrained line, and fix any value that contradicts;
  - depth-first search when propagation stalls, branching on the first unknown
    cell of the most constrained line, filled first, propagating again at every
    node. The search is bounded by a fixed work budget counted in line solves.

Deterministic: the search is driven by fixed work budgets only — it never reads
the clock, random numbers or environment variables, so the same input always
produces byte-identical output.

## Run it

```sh
node main.ts
# reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt
```
