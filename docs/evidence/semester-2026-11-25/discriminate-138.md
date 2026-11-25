# Semester discrimination gate — 2026-11-25

Command (run from the repository root, after `record` for the 138-task corpus):

```
node benchmark/dist/cli.js discriminate --corpus semester
```

Result, exit code **0**:

```
138 suite(s): 138 discriminating, 0 non-discriminating, 0 unmeasurable (a suite that passes on the
pristine snapshot cannot measure anything)
138 of them ship a reference implementation, and 0 of those fail it
0 ship visible tests of their own, and 0 of those fail on the snapshot or with the reference
benchmark discriminate OK — every hidden suite fails on the pristine snapshot, so a pass over it is
evidence that a run changed something.
```

Runner: vitest 2.1.9 (the repository's own); Python in Docker (`python:3.11-slim`), every declared
acceptance file, `--network none`.

## What this proves

Every one of the corpus's 138 executable tasks has a hidden acceptance suite that fails on the task's
unmodified snapshot. A run that passes it therefore changed something measurable; a suite that passed on the
snapshot would measure nothing.

The Python set's 27 suites are 24 counted recent issue fixtures plus 5 older-conditioned counted
reproductions and 2 supplemental ones (click #2110, pytest #10210). The 24 counted ones are named in
`benchmark/semester/README.md`.

## Per-suite verdicts (Python set only, the ones this session added or changed)

| Task | Snapshot failure |
|---|---|
| py19-pytest-11933-warn-explicit-module | `AssertionError: DeprecationWarning not raised` |
| py20-pydantic-13460-validate-as-serialization | `AssertionError: 'serialization' not found in {...}` |
| py21-urllib3-5346-cached-key-replaced | `AssertionError: ('foo',) is not ('foo',)` |
| py22-pytest-14724-no-summary-hook | `AssertionError: 'failures' unexpectedly found in [...]` |
| py23-werkzeug-3127-auth-trailing-space | `AssertionError: 'Bearer ' != 'Bearer'` |
| py24-packaging-1500-arbitrary-equality | `AssertionError: foo===arbitrarystring,>= 1 ; … was rejected` |
| py25-click-2110-context-settings | `AssertionError: TypeError(... unexpected keyword argument 'context_settings' ...)` |
| py26-pytest-10210-approx-nested | `AssertionError: a nested dict inside a list was accepted` |
| py27-pydantic-13938-unpack-typed-dict | `AssertionError: 'var_kwargs_mode' not found in ...` |

Every one of them also passes with the task's `reference/` overlay applied.

## A correction this session made

`py24-packaging-1500-arbitrary-equality` first used `unittest.subTest` per case. On the broken snapshot the
marker form raised `InvalidRequirement` *inside* a subtest, so `unittest` reported `FAILED (failures=0)` and
the gate correctly called the suite `unmeasurable` even though `benchmark/semester/check-fixture.mjs` said
"OK (assertion failure)". The acceptance now fails with an explicit `self.fail(...)` whose message names the
rejected string, and the gate reports it discriminating. The helper is convenient; the gate is the arbiter.
