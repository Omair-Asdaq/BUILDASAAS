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
| Deployment / maintenance | "zero attempted" | **Hardcoded null.** `live-executor.ts` writes `deployment: null, remediation: null` for every live run. Needs an executor change plus paid runs — out of scope. |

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

The committed results predate these changes, so their recorded counters remain `0`. The derived
figures above are what those records actually say; a re-run would now record the counters directly.

## What still genuinely needs runs (not done here — each costs money)

- **Deployment and maintenance metrics**: the executor records `null`; measuring them needs an
  executor change and a live pass.
- **A re-run of the test split** so the corrected counters land in the records rather than being
  derived after the fact.
- **The two-rater requirement**: excluded at the owner's instruction.
