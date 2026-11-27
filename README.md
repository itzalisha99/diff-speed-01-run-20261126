[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![Rank](https://make.fun/badge/diff-speed-01-run-20261126/itzalisha99/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![Reward](https://make.fun/badge/diff-speed-01-run-20261126/itzalisha99/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# Diff two texts faster

A faster drop-in for make.fun's own `makefun-diff` 1.0.0, written for the
[make.fun bounty](https://make.fun/bounty/diff-speed-01-run-20261126) of the
same name. `solve.js` answers exactly as `makefun-diff` does on every case —
same patch, same tie-break, same `%` lines — only faster. `main.ts` is the
program the harness runs: it reads `/input/cases.json`, answers each case
with `run()`, and writes `/output/answers.json`.

## How it is faster

The reference (`makefun-diff`, derived from jsdiff) builds its edit script
from path objects and component lists, allocating a new object per step.
This entry keeps the same rule — Myers's greedy search, ties to the
deletion, snakes followed to the end, first path to both ends — but runs it
on integers:

- **Lines are interned once per case.** Each distinct line gets one small
  integer id (a terminated line and an unterminated line with the same
  characters intern apart), so every comparison inside the search is one
  integer compare, never a string compare.
- **The search keeps its diagonals in typed arrays and allocates nothing
  per step.** No path objects, no component objects, no per-step garbage
  for the collector to sweep. The whole history it needs for the walk back
  is one small `Int32Array` per depth; which step reached a diagonal is
  re-derived on the walk back by the same rule, so no second history is
  written. The deletion candidate for a diagonal is the insertion
  candidate of the one before it, so it is carried along instead of being
  read twice.
- **Nothing is cached from one case to the next.** Every case gets a fresh
  interning table and fresh search arrays; the answer depends only on its
  own two texts.
- The patch is printed straight from the runs, one push per line, and
  `main.ts` turns V8's incremental marking off before importing `solve.js`
  (the rules let an entry tune V8's flags this way).

## Measured speed

Against the reference on the kit's practice set (4 cases, 21k–32k lines
each, in-process, same machine, Node 24):

| case | this entry | reference | speedup |
|------|-----------|-----------|---------|
| g-0001 | ~130–190 ms | ~350–630 ms | ~2.6–3.3x |
| g-0002 | ~110–200 ms | ~340–530 ms | ~2.7–3.2x |
| g-0003 | ~75–150 ms | ~290–470 ms | ~2.9–3.8x |
| g-0004 | ~75–100 ms | ~290–340 ms | ~2.7–3.8x |

(The ranges are across repeated runs; the shared machine's CPU is noisy,
so the ratio matters more than any single number. Average about 3.1x.)
Every answer is byte-identical to the reference on all 4 practice cases,
and on 100 adversarial cases: 48 freshly generated cases from 12 random
seeds plus 52 hand-made edge cases (empty texts, no trailing newline,
`\r\n` mixes, identical texts, all-different texts, repeated lines,
swapped and moved blocks, huge inputs, unicode and emoji lines).

The kit's own `grade-local` on the practice instance: 4 of 4 cases pass,
L1 regrade reproduced byte for byte.

## Files

- `solve.js` — the entry: `run(input)` returns the patch as one JSON
  string. Dependency-free ES module.
- `main.ts` — the driver: reads `/input/cases.json`, answers each case,
  writes `/output/answers.json`.

## License

MIT. See [LICENSE](LICENSE).
