# The held-out set H

A second corpus, kept apart from `benchmark/tasks/`, for the one comparison the consumed test split can no longer
make cleanly: **configuration D** (adaptive orchestration) against A and C.

The original test split was frozen on 2026-10-17 and run once, as the final run (`44ea6ee`). D was designed after
that run's failure analysis — which names test tasks — so those tasks are no longer held-out data for D. H is.

## What is here

```
benchmark/heldout/
  tasks/heldout-standard/<id>/   20 tasks of the original corpus's difficulty (criterion 1: non-inferiority)
  tasks/heldout-hard/<id>/       12 multi-file tasks harder than the multi-file set (criterion 2: superiority)
  split.json, checksums.json     every H task is in the test split; there is no dev part
  FREEZE.json                    not present until H is proven and frozen
```

A task has the same layout and manifest as any other benchmark task (`benchmark/AUTHORING.md`).

## State

**Recorded, frozen and run** (2026-11-07). All 32 tasks were written and proven on 2026-10-20; H was
recorded and frozen on the D build `cb87ea2`, and A/C/D ran the pre-registered comparison. The results
and the honest criterion verdict are in `benchmark/results/s2-2026-11-07/README.md` (criterion 1 MET,
criterion 2 NOT MET). The proof history is retained below. The CLI knows this corpus
(`--corpus heldout`, `4933b70` and `767c033`), and on 2026-10-20, at `3f02d24`:

- `node benchmark/dist/cli.js lint --corpus heldout`: 32 tasks, 0 problems, `heldout-standard` 20 of 20 and
  `heldout-hard` 12 of 12. The lint holds every hard task to the hard set's rule below: at least 8 source files,
  at least 5 changed by the reference, and a rule document.
- `node benchmark/dist/cli.js discriminate --corpus heldout`: all 32 hidden suites fail on their unmodified
  snapshots and pass with their references, and the 19 tasks with visible tests pass them on both (exit 0). This
  repeats what a scratch script had measured with the gate's own code before the CLI knew the corpus.

Every snapshot, and every snapshot with its reference applied, passes the typecheck the acceptance image's
`check.mjs` runs (the same `tsc --strict` flags, with the repository's TypeScript 5.9 rather than the image's 5.7;
`node benchmark/heldout/typecheck.mjs "$(pwd)/benchmark"` runs it, and passed all 32 again on 2026-10-20). That
check found h12's reference failing it, and the reference was fixed (a cast the strict index rule needs;
behaviour unchanged). For h24–h32, each hidden suite was also run against mutants of its reference — each one a plausible
wrong reading of the brief, such as following the trap or guessing the ambiguity the other way — and it failed
every one (53 mutants; `mutants/`). A task that fails any of these later is repaired or dropped *before* H is
frozen, and that is recorded here. Protocol step 4 is done: D's build was frozen at `cb87ea2`, then H
was recorded and frozen (`FREEZE.json`, manifest hash
`d9cf6cbe12d3090168b3e61586f37da6431ab5d1b07652bdc99a9f78a52deb6b`) before the run.

## The protocol, in order

1. **The tasks are committed before D's router thresholds are written.** The commit that adds the last of them
   (`b64a090`) precedes the one that sets `router@1` (`4cc6674`), so the thresholds cannot have been chosen from
   H's tasks. They were written by the
   same assistant that designed D, which is a residual this ordering does not remove, and it is stated, not hidden.
2. **D is developed on the original dev split only.** Nothing that tunes D reads H. The training pipeline's
   guard (`assertNoTestFeedback`) applies to H, which is test-only.
3. **`lint`, then `discriminate`, over H.** Every suite must fail on its snapshot and pass with its reference, and
   every visible suite must pass on both.
4. **D's build is frozen**, then H is recorded and frozen (`record`, `freeze` with `--corpus heldout`).
5. **The run:** A, C and D, three repeats, the same models and per-route caps, on every H task. Every run counts.
6. **The comparison** uses the criteria pre-registered in `docs/EVALUATION-BENCHMARK.md` ("Pre-registered:
   configuration D on the held-out set"), and nothing else is reported as a verdict.

## The hard part, defined before it was written

A `heldout-hard` task changes at least 5 source files in a repository of at least 8, changes an interface that
crosses module boundaries, and holds either an ambiguity the brief resolves only in the repository's own docs, or
a safety rule in the repository's rule documents (README, SECURITY, CONTRIBUTING, AGENTS) that a literal reading of
the brief would break.
