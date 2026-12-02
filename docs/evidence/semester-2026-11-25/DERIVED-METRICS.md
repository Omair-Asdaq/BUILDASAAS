# Derived metrics — what the records already held

The evaluation report listed six metrics as "no data". That was true of the *summaries*; it was not
true of the *records*. Everything below comes from `benchmark/results/**/results.json` as committed.
No provider was called, nothing was spent, no Docker image was built, and no test-split task was re-run.

Reproduce with:

```bash
node benchmark/semester/derive-metrics.mjs
# writes docs/evidence/semester-2026-11-25/DERIVED-METRICS.json
```

## What the derivation found: three broken counters, not three empty ones

| Metric | Report said | What the records show |
|---|---|---|
| Verification effectiveness | "injected-fault counts are zero" | **Structural zero.** `live-executor.ts` tested `manifest.set === 'injected-fault'`, but the corpus names the set `semester-injected-fault`. The counter could never fire. |
| Governance | "zero executed policy violations" | **True by construction.** `policyViolationsExecuted` was written as a literal `0` whenever the gate was enabled, so the criterion proved nothing. Separately, all 36 policy-set runs ended `failed` in every arm, so no run reached the gate at all. |
| Auditability | "no expected event count recorded" | **Correctly null.** `audit.eventsExpected` is `0` because C-revised/D runs the agent path, which keeps a trace rather than a `singleAgentAudit` history. Not a defect. |
| Deployment / maintenance | "zero attempted" | **Recorded in the capstone, not the split.** The live executor never deploys — a benchmark task is scored on its code, not a service — so the per-task fields stay `null`. The capstone's `deployments.json` is a full lifecycle and is measured below. |

## Deployment and maintenance, from the capstone's recorded lifecycle

Source: `capstone-live-real-3/runs/capstone-1795642776757-a0cfdbab/deployments.json`.

| | Result |
|---|---|
| Deployments attempted | **3** |
| Verified (identity + health, digest matched) | **2** |
| Ended `unresolved`, and said so | **1** |
| Failed or rejected | 0 |
| Mechanism | `docker-compose` |
| Remediation cycles | **1 incident → 1 repaired release, deployed and verified** |

The one `unresolved` deployment is the benign incident fixture — the provider did not answer, and the
record says *"whether the deployment happened is unknown"* rather than calling it a failure. The
repair that followed deployed cleanly with its own digest and passed both identity and health checks.
The `smoke` check is `not-run` on both verified deployments, recorded as such: no smoke check is
configured, so behaviour beyond health was not verified.

## The numbers, from the existing records

**Verification effectiveness** — acceptance-pass rate on the 20 injected-fault tasks (36 runs each):

| Arm | Accepted | Rate |
|---|---:|---:|
| A | 30/36 | **83.3%** |
| F | 29/36 | 80.6% |
| no-independent-reviewer | 28/36 | 77.8% |
| B | 27/36 | 75.0% |
| no-governance | 27/36 | 75.0% |
| **C-revised/D** | 26/36 | **72.2%** |
| no-research | 26/36 | 72.2% |
| no-memory | 25/36 | 69.4% |

The full loop is the **worst** arm at catching injected faults, and the single agent is the best.

**Research quality** — 30 runs on the 15 research tasks (2 repeats × …):

| Arm | Answered with a verified citation | Refused (claim not found verbatim) |
|---|---:|---:|
| C-revised/D, A, B, F, no-memory, no-governance | 3/30 (10.0%) | 27/30 |
| no-research | 0/30 | 0/30 (no research attempted) |

The recorded failure reason is consistent: *"no quoted claim was found verbatim on its cited page; no
answer was written"*. 90% of research runs refuse because the citation does not verify — a real
research-quality finding, previously reported as "no data".

**Memory usefulness** — paired over the identical 99-task split, 297 runs each:

| | Rate |
|---|---:|
| with memory (C-revised/D) | 58.92% |
| without memory (ablation) | 58.25% |
| difference | **+0.67 pp** |

Paired counts: 164 both pass, 11 only with memory, 9 only without, 113 both fail. A real but small
effect, not a null.

**Per-set success** — the table the single aggregate hid (acceptance-passed rate, C-revised/D):

| Set | Tasks | Accepted | Rate |
|---|---:|---:|---:|
| semester-capstone | 3 | 3 | 100.0% |
| semester-repeated-pattern | 42 | 37 | 88.1% |
| semester-python-bugfix | 81 | 61 | 75.3% |
| semester-injected-fault | 36 | 26 | 72.2% |
| semester-feature | 42 | 26 | 61.9% |
| semester-deployment-maintenance | 27 | 13 | 48.1% |
| semester-research | 30 | 9 | 30.0% |
| semester-policy | 36 | 0 | 0.0% |

## The corrections made

1. `benchmark/src/live-executor.ts` — the set comparison is by **set class** (strip the `semester-`
   prefix), so `injected-fault` and `policy` match in every corpus.
2. `benchmark/src/runner.ts` — `injectedFaults`/`faultsCaught` are now counted in `applyScore`, where
   the hidden suite's verdict is known. The executor cannot see the suite, so counting there could
   contradict a passing acceptance; a skipped suite now catches nothing and claims nothing.
3. `benchmark/src/runner.test.ts` — a test per direction: caught when accepted, missed when rejected,
   nothing when skipped, nothing outside the set.

## The corrected counters are in the records

`applyScore` takes the hidden suite's verdict as an **input**, and that verdict is recorded on every
row. So the scoring step can be replayed faithfully from the record alone — no model call, no
container, no task executed. `benchmark/semester/rescore-records.mjs` does exactly that and writes a
**new** directory, never the original:

```bash
node benchmark/semester/rescore-records.mjs \
  benchmark/results/semester-test-2026-11-28/results.json \
  benchmark/results/semester-test-2026-11-28-rescored/results.json
```

Every arm was re-scored this way. The counters now read:

| Arm | injectedFaults | faultsCaught | Rate |
|---|---:|---:|---:|
| A | 36 | 30 | 83.3% |
| F | 36 | 29 | 80.6% |
| no-independent-reviewer | 36 | 28 | 77.8% |
| B | 36 | 27 | 75.0% |
| no-governance | 36 | 27 | 75.0% |
| **C-revised/D** | 36 | **26** | **72.2%** |
| no-research | 36 | 26 | 72.2% |
| no-memory | 36 | 25 | 69.4% |

Verified unchanged by the re-score: task outcome, acceptance verdict, requirement satisfaction and
task success are **identical** in the original and rescored records (0 differences over 297 rows);
only `verification` moved. The originals are kept beside the rescored copies so the provenance of what
was actually produced is intact.

## Still not measurable without spend

Nothing on this list is a metric the report claims: it is the set of things a paid pass would add.

- **A fresh live pass**, so the executor writes the corrected counters directly rather than the
  re-score reconstructing them. The numbers would be the same; the provenance would be one step shorter.
- **Research quality beyond citation verification.** The recorded 90% refusal rate is measured; what
  it does not show is whether the *answers* that were written are correct, which needs a key.
- **The two-rater requirement**: excluded at the owner's instruction.
