# Mutants of the hard tasks' references

Each file holds mutants of one `heldout-hard` task's reference: the reference with a few exact edits that make it a
plausible wrong solution, such as following the brief's trap, guessing the brief's ambiguity the other way, or
dropping a rule the repository's documents state. A hidden suite that passes a mutant does not score the reading it
was written to score, so it is repaired before H is frozen.

```json
{ "set": "heldout-hard", "task": "<id>", "name": "<the wrong reading>", "edits": [{ "file": "src/x.ts", "old": "…", "new": "…" }] }
```

Each `old` must occur exactly once in the reference's file. `run-mutants.mjs` builds the task's score layout with the
gate's own `writeScoreRoot`, applies the reference and then the edits, and runs the hidden suite with the gate's
`localVitestRunner`, the same runner `discriminate` uses:

```sh
node benchmark/heldout/mutants/run-mutants.mjs "$(pwd)/benchmark" benchmark/heldout/mutants/<task>.json
```

It needs `benchmark/dist` built, and no model, network or container. On 2026-10-20 all 53 mutants of h24–h32 failed
their hidden suites. h21–h23 have none yet.
