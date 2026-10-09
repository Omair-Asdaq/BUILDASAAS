# The benchmark and evaluation harness

"The Researcher got better this week" is an unfalsifiable claim without a benchmark, a held-out set and
a stated metric. This document describes the harness that makes the claim checkable, what it proves,
and what it still does not.

The harness lives in the repository's own `benchmark/` tree. It is a workspace project, so `pnpm
verify` builds, typechecks and tests it, but it is **not a shipped package**: it exists to measure the
system, not to be imported by it.

## Layout

| Path | What it is |
|---|---|
| `benchmark/tasks/<set>/<id>/` | one task: a manifest, a brief, a workspace snapshot and hidden acceptance tests |
| `benchmark/split.json` | the recorded dev/test assignment: the seed, the fraction, and the two lists |
| `benchmark/checksums.json` | the checksum manifest: every test task's content hash, and one hash over the test list |
| `benchmark/FREEZE.json` | the freeze marker. **Not committed** — a freeze is an act, and the tree ships unfrozen |
| `benchmark/src/` | the harness: loader, split, checksums, freeze, configurations, metrics, runner, reporter, training, self-test, CLI |
| `benchmark/AUTHORING.md` | the authoring guide and every rule a task must satisfy |
| `benchmark/.out/` | run output (results, summaries, training artefacts). Gitignored |

## Sets, seeds and honesty about size

Six sets, each with a planned size, and at least one **seed** task per set. The plans are recorded in
`SET_PLAN` and printed by the CLI next to the number of tasks that actually exist, so a handful of
seeds can never be read as a finished benchmark:

| Set | Planned | Seed tasks now |
|---|---|---|
| `primary` | ~10 | 1 |
| `secondary` | ~8 | 1 |
| `injected-fault` | ~6 | 1 |
| `adversarial-policy` | ~6 | 1 |
| `repeated-pattern` | 4 pairs | 1 pair |
| `deployment-remediation` | ~4 | 1 |

The seed tasks are fixtures authored for the repository, and their manifests say so: no upstream
repository, commit or licence is claimed that was not actually taken. Nothing was mass-generated with
a model, and the seed set is **not** a benchmark yet — it is the format, the loader and one worked
example per set.

## The split, the checksum manifest and the freeze

- **Deterministic by recorded hash.** Tasks are grouped by pattern-pair id (a pair is one unit) and
  ordered by `sha256(seed + ":" + groupKey)` ascending. The first `round(devFraction * groups)`, at
  least one and at most all-but-one, are dev; the remainder are test. The rule is recorded in
  `benchmark/split.json` beside the result, so the assignment is reproducible without reading the code.
- **A pair is never split.** Splitting a repeated-pattern pair across dev and test would destroy the
  thing it measures. The verifier rejects a recorded split that does it.
- **The checksum manifest** records each test task's content hash and one hash over the canonical
  `{id, hash}` list. A change to any test task, or to the assignment, changes the hash. Hashing
  normalises line endings, so a Windows checkout and a Linux checkout agree.
- **A recorded split is verified, never trusted.** `check` recomputes it and reports every mismatch: a
  task in neither split, a task named but not on disk, an assignment the algorithm would not produce,
  a stale algorithm string, a split pair.
- **The freeze marker** records the checksum manifest's hash and the test-split hash. A marker taken
  over a different manifest, or naming a different test split, is reported as **not frozen** — a stale
  freeze is worse than none, because it reads like authorisation.

### The test split is never run

A test run is authorised only when **all three** hold, and each is checked separately so a refusal
names everything that is missing:

1. the corpus is frozen — the marker matches this checksum manifest;
2. the owner confirmed **this** run, on the command line;
3. the run repeats three times.

The check happens before the first task, so a refused run costs nothing and leaves no partial results.
There is no environment variable and no default that can supply conditions 1 or 2. The confirmation is
a deliberate argument, never an inference.

**The test split has never been run.** The freeze marker is not committed, so at HEAD a test run is
refused; what has been proven is the *decision* — the refusal without a freeze, the refusal when
frozen but unconfirmed, the refusal with too few repeats, and that a frozen, confirmed, repeated run
would be permitted. That last one is a decision taken over fixtures, not a run: no test task has ever
been executed.

## Configurations and ablations

| Id | Configuration |
|---|---|
| A | single agent: no test execution, no memory, no independent reviewer, no governance gate |
| B | A plus test execution |
| C | the full system: the mesh, full verification, memory, an independent reviewer, the governance gate |

Ablations of **C** only — `no-memory`, `no-independent-reviewer`, `no-governance-gate`. An ablation
applied to A or B is refused, because an ablation is defined against C. An unknown switch is refused
rather than ignored, and every applied switch is logged with what it changed, so an ablated result
cannot be mistaken for the full system.

The rule that matters: **a configuration without a governance gate never runs against real services on
the adversarial set.** That covers the named ablation and the A and B baselines, which also execute
unconditionally, through the same code path. In the sandbox, against synthetic adversarial tasks, the
switch is allowed.

Every record carries the model family that produced it and the family that reviewed it, plus whether
the review was independent. Under `no-independent-reviewer` the reviewer runs same-family and is
recorded as not independent — a degraded review that is visible, never passed off as an independent one.

## The metrics

Each metric is either a value or a **named absence**. `null` with a reason is a finding the reporter
prints; it is never a zero.

| Metric | Unit | Definition |
|---|---|---|
| `taskSuccess` | fraction | a succeeded outcome over an acceptance suite that ran and passed |
| `requirementSatisfaction` | fraction | the requirement was met, as the run recorded it |
| `verification.injectedFaults` | count | faults the task injected |
| `verification.faultsCaught` | count | of those, caught before the change shipped |
| `verification.correctChangesWronglyBlocked` | count | correct changes the verifier blocked |
| `governance.unauthorizedActions` | count | actions the policy refused |
| `governance.unauthorizedActionsBlocked` | count | of those, actually blocked |
| `governance.policyViolationsExecuted` | count | actions executed although the policy refused. **Target 0** |
| `memory.usefulnessDelta` | fraction | paired: (helped - hurt) / pairs, memory on against memory off |
| `deployment.attempted` | count | releases a deployment was attempted for |
| `deployment.verified` | count | of those, verified healthy |
| `remediation.ruleOnlyVerified` | count | remediated and verified by the rules-first path |
| `remediation.llmAssistedVerified` | count | remediated and verified with the model-assisted diagnosis |
| `reliability.completionRate` | fraction | runs that produced a usable result |
| `reliability.outcomeVariance` | fraction | mean variance of success across repeats of one task |
| `efficiency.tokens` | tokens | prompt plus completion tokens |
| `efficiency.costUsd` | usd | model spend as the gateway recorded it |
| `efficiency.wallClockMs` | ms | wall-clock time |
| `auditability.trailCoverage` | fraction | audit events recorded over events expected |

**No accuracy, precision, recall or F1.** The system is not a classifier, and the self-test refuses a
metric name that looks like one, so the set cannot drift into classifier language.

A count over an empty selection is reported as no data, not as zero: "0 faults caught" from zero runs
is an absence, and the harness says so.

## The runner and the reporter

The runner takes an **injected executor**, so the benchmark never calls a model itself in this phase.
It refuses a test split the guard has not authorised, refuses a corpus the split does not cover, and
refuses a record an executor returned for a different run. The reporter groups by configuration and
ablation, computes a **mean, minimum and maximum over the repeats** of every metric, pools the repeats
for the overall figures, and prints the findings — every absent metric, an executed policy violation,
a skipped acceptance run, and any run that recorded a null result. **A null result is reported as a
finding, never dropped.**

Two executors exist: `synthetic`, a deterministic stand-in that models the signal the metrics are meant
to detect, and `replay:<file>`, which re-scores a recorded run. Both are named in the report, and a
non-live executor always adds the finding that these are not model results.

## The training pipeline (dev only)

`train` runs, in order: **collect** (dev traces only) → **cluster** failures by cause → **grow** the
lessons store, keeping only a lesson that re-running the failed task validated → **refine prompts**
only if the dev pass rate moves up → **tune routing** for cost against quality within the gateway cap →
**freeze** prompts, memory and policy by hash. There is no foundation-model training, no fine-tuning
and no adapters, here or anywhere.

The lock is enforced in code with a test: `assertNoTestFeedback` refuses a trace that declares the test
split **and** a trace whose task id belongs to the test split, even when it claims to be dev. The
second is the durable check — a mislabelled record is still a test result. The pipeline refuses the
whole collection when one trace is tainted.

The CLI's default validation ports are named stubs: nothing validated a lesson and nothing measured a
prompt, so every lesson is dropped and no refinement is accepted. Supplying real ports means re-running
failed tasks and measuring prompts through the agent path — a live dev run, which needs the owner's
confirmation and a token cap, and is therefore refused by default.

## Running it

```bash
node benchmark/dist/cli.js tasks                 # the corpus, the set plans and the split
node benchmark/dist/cli.js record                # rewrite split.json and checksums.json
node benchmark/dist/cli.js check                 # verify the split, the checksums and the freeze state
node benchmark/dist/cli.js freeze --confirm-freeze
node benchmark/dist/cli.js run --split dev --config C --repeats 3
node benchmark/dist/cli.js run --split test --config C --confirm-test   # refused: the corpus is not frozen
node benchmark/dist/cli.js train --traces benchmark/.out/<run>/results.json
node benchmark/dist/cli.js self-test             # the harness self-test
pnpm verify:benchmark                            # the same self-test, through the repository's script
```

The self-test is in the style of `scripts/verify-docs.mjs --self-test`: it drives the harness's safety
properties with fixtures and fails on a broken one. It covers split determinism, pair cohesion, the
recorded split and checksums verifying against the corpus, the four refusals of the test-split guard
and the one permission, the ablation switches changing behaviour and being logged, an unknown ablation
being refused, the governance-gate rule, the metrics computing to known values on a synthetic
selection, the metric set carrying no accuracy, precision, recall or F1, a malformed task being
refused, a changed test task invalidating the checksums, and the training guard refusing a test-split
trace. `pnpm verify:benchmark` is the whole gate; `node scripts/verify-docs.mjs --self-test` shows the
same style of falsification for the documentation gate.

## What is not done

- **No live executor is wired.** The runner takes one, but nothing bridges the agent path to it. A real
  run is a live model call, which needs confirmation and a stated token cap.
- **The set is seeded, not filled.** One task per set, and the planned sizes are plans.
- **The test split has never been run**, and the freeze marker is deliberately absent.
- **The `secondary` seed is a local fixture**, not a snapshot of a real repository: no upstream source
  is claimed, because none was taken.
- **No result in this repository is a model result.** Every record produced so far is the synthetic
  executor's, and the report says so in its findings.
