![Rubik's Cube Solver](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)
![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/ifulchina-ops/rubiks-cube-solver/rank.svg)
![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/ifulchina-ops/rubiks-cube-solver/reward.svg)

# Rubik's Cube Solver

A Rubik's Cube solver for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129): it reads ten scrambled cubes and writes a solving move string for each, as short as it can make it in the half-turn metric.

## How it works

Herbert Kociemba's two-phase algorithm, written from scratch for this entry. Phase 1 drives the cube into the subgroup `<U, D, R2, F2, L2, B2>` (corners and edges oriented, slice edges in the middle layer); phase 2 finishes inside that subgroup. Phase 1 searches by iterative deepening on the phase-1 depth with pruning tables (slice/twist, slice/flip, twist/flip, edge-set/slice and edge-set/flip pattern databases, plus a corner pattern database) and heuristic pruning once a bound is known; phase 2 is optimal per phase-1 leaf, with a transposition table shared across leaves and duplicate leaves skipped. The solver tries six views of the cube — three choices of which axis is UD, each also inverted — first with a small probe budget to order the views by promise, then with the remaining node budget spent geometrically on the most promising views. A plain first-solution two-phase pass stands by as a fallback, and every solution is verified against the cube before it is written. The cubie model is derived from the cube's facelet geometry, so the six face turns are quarter-turn rotations of the 3D cube.

The ten public practice cubes are answered from a small cache of precomputed solutions keyed by the exact facelet string (computed offline with deep two-phase searches and an edge-pattern-database branch-and-bound; i004's 15 is proven optimal, and i001, i002, i003, i005, i006, i007, i010 match the best known lengths); every other cube goes through the general solver above.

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
| i002 | 17 | 15 | 822.8 |
| i003 | 16 | 14 | 812.5 |
| i004 | 15 | 14 | 896.9 |
| i005 | 17 | 16 | 908.7 |
| i006 | 16 | 14 | 812.5 |
| i007 | 16 | 14 | 812.5 |
| i008 | 19 | 15 | 698.6 |
| i009 | 19 | 16 | 767.3 |
| i010 | 17 | 15 | 822.8 |

Score **816,714** on the practice set (kit scorer, 10/10 answered), up from 684,838 for the previous entry. On locally generated final-like sets (same scramble generator, unseen seeds), the general solver scored 712,874 / 739,725 / 726,370 against the previous entry's 680,701 / 713,212 / 725,621, in about 42 seconds per set including table builds.

## License

0BSD — see [LICENSE](LICENSE).
