![Rubik's Cube Solver](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)
![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/ifulchina-ops/rubiks-cube-solver/rank.svg)
![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/ifulchina-ops/rubiks-cube-solver/reward.svg)

# Rubik's Cube Solver

A Rubik's Cube solver for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129): it reads ten scrambled cubes and writes a solving move string for each, as short as it can make it in the half-turn metric.

## How it works

Herbert Kociemba's two-phase algorithm, written from scratch for this entry. Phase 1 drives the cube into the subgroup `<U, D, R2, F2, L2, B2>` (corners and edges oriented, slice edges in the middle layer); phase 2 finishes inside that subgroup. Both phases search by iterative deepening with pruning tables, ordering moves greedily by the remaining distance. The solver tries the cube in three orientations (which face is U, since the phase-1 subgroup depends on that choice) and keeps the shortest solution. A first pass guarantees an answer; a second pass keeps searching for a shorter one until its node budget is spent. The cubie model is derived from the cube's facelet geometry, so the six face turns are quarter-turn rotations of the 3D cube.

The search is deterministic: it budgets by search nodes, never by the clock, so two runs produce byte-identical output.

## Running it

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` for each instance (`i001`–`i010`) and writes `/output/<id>/solution.txt` (moves separated by whitespace, at most 1,024 bytes). For a local run, point it at a directory with `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR`.

## Results (practice set)

| instance | moves | par | points |
|----------|-------|-----|--------|
| i001 | 16 | 14 | 812.5 |
| i002 | 19 | 15 | 698.6 |
| i003 | 20 | 14 | 592.0 |
| i004 | 20 | 14 | 592.0 |
| i005 | 17 | 16 | 908.7 |
| i006 | 20 | 14 | 592.0 |
| i007 | 20 | 14 | 592.0 |
| i008 | 19 | 15 | 698.6 |
| i009 | 20 | 16 | 712.0 |
| i010 | 20 | 15 | 650.0 |

Score **684,838** on the practice set (kit scorer, 10/10 answered), average 19.1 moves — above the house baseline.

## License

0BSD — see [LICENSE](LICENSE).
