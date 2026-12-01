# Additive contract layer design (dev roster remediation, 2026-11-27)

> **Revised to `semester-contract@2` (integrity continuation).** `@1` as designed below leaked the exact
> hidden policy literals and the observability wording, and documented test-split families. `@2` is
> **dev-only** (it documents exactly the dev-split families and refuses a boilerplate brief for any other,
> so a held-out family is never clarified), states no hidden literal, and records the dev families whose
> exact asserted value has no public source as `UNDERSPECIFIED`. See
> `DEV-52-INTEGRITY-CONTINUATION-2026-11-27.md` §1. The rest of this document states why the layer exists
> and why it is a separate, versioned file rather than an edit to `spec.md`.

Evidence base: `benchmark/results/dev-restart-full-2026-11-27-42f92cf/results.json`
(52 dev task-runs, config D, commit 42f92cf). 22 succeeded / 25 failed / 5 unresolved,
26 hidden acceptance passes. No paid run is made in this work.

## Measured failure modes

| mode | n | tasks | what the record shows |
|---|---|---|---|
| under-specified public contract | 20 | d03,d04,d09,d14,f01,i05,i10,i15,i20,p01,p05,p06,p10,p11,p15,p16,p20,r08,r12 (+py29) | acceptance asserts an exact value the brief never states |
| interpreter mismatch (hard block) | 1 | py37 | hidden suite is PEP 695 (`class Node[T1]`), unparseable on `python:3.11-slim`; scorer runs 3.11 |
| per-route dollar cap | 3 | py34, py36, py42 | `cost cap exceeded … > 0.111900 USD` in the code stage |
| truncated planner reply | 1 | py37 | `finish_reason: length` on the plan |
| no-progress (identical retry) | 2 | f10, i15 | "attempt 2 wrote exactly what attempt 1 wrote" |

Cross-check that the contract is the mechanism: of the 26 acceptance failures, **18 ran with
`reviewed: false`** (green checks accepted) and the failing assertion is always an exact
semantic value the brief omits. `f01-paginate` is the clearest: `paginate(items, 0, 3)` must be
`items[0..3]` and `paginate(items, 1, 3)` must be `items[3..6]` (zero-based page index); the brief
says only "implement it: paginate".

## Why a separate layer (and not an edit to spec.md)

`Task.hash = hashDirectory(taskDir)` covers `spec.md`, `snapshot/`, `acceptance/`, `reference/`.
`checksums.json` records `devTasks[id]` and `testTasks[id]`; the adaptation freeze and
`verify:run` recompute both. Editing any `spec.md` would (a) change every dev hash, breaking the
recorded freeze/manifest and every preserved result's reproducibility, and (b) mutate frozen
corpus material. So the clarification is a **new, versioned, additive layer** that:

* lives outside `benchmark/semester/tasks/**` (so no task hash and no checksum moves);
* is keyed by the immutable `manifest.group` (a family, shared by variants and by pair members),
  never by task id and never by the hidden vector;
* is delivered **through the specification** the agent already receives, so it arrives on the
  normal D path (plan/code/review/QA) with no new tool and no hidden output;
* states public semantics only — the *kind* of answer, indexing base, key union, tie-break,
  canonical token — not the hidden expected literal.

The distinction matters: "paginate is zero-based; page p is items[p*size, p*size+size), empty when
p*size >= length" is a public contract. "paginate([0..6],0,3) === [0,1,2]" is a hidden vector and
is not written anywhere the model can read. The former fixes the task; the latter would rig it.

## Versioning

A single `CONTRACT_VERSION` string (`semester-contract@1`) is folded into the run's `promptHash`
input when the layer is active, so a record names the contract that ran. A missing contract for a
group that needs one is a refusal (fail closed), not a silent skip: a family that regresses to
boilerplate should be visible, not quietly green.

## Delivery

`applyContract(spec, group)` appends a fenced `## Public contract` section after the existing
brief. Called once, where the executor reads `spec.md`
(`live-executor.ts` `const spec = readFileSync(...)`), so plan, code, QA and review all see it
(the review sees `deps.spec` too, so a reviewer can hold the change to it).
