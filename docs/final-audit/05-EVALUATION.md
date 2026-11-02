# Evaluation — preliminary audit

No new live benchmark or ablation was run in this audit. The successful addition demonstrations are engineering smoke tests, not a comparative evaluation. The frozen test tasks must not be used for development or prompt tuning; do not open or copy hidden answers into model context.

**Current cost-accounting blocker:** the gateway retains in-memory reservations for attempts whose provider usage is unknown, and those holds and unknown-attempt records are lost on restart. New benchmark task records retain those attempts separately; aggregate token and cost metrics, and repeat summaries containing incomplete usage, are unavailable rather than presented as complete. The pass ledger is now written in two phases on every live benchmark path (`run`, `calibrate`, `capstone` and `learn`): a durable attempt intent before a model can be called, finalized with the measured usage or as unknown afterwards, with serialized atomic updates. A crash, a scorer throw or a second writer can no longer leave spend unrecorded while the ledger reads as complete — an unfinished intent refuses the next live preflight, and a corrupt ledger is still refused rather than reset. What remains: recovery of an unfinished intent is manual (an operator must settle it against the provider's records), the product's worker and orchestrator paths have no pass ledger, and the preflight ceiling is an estimate. The numeric per-task cost remains a subtotal of reported usage. Do not run or interpret a new live comparison as a complete cost evaluation until gateway accounting is durable. See FA-024 and FA-034, and `evidence/accounting-2026-11-01/`.

The pass ledger refuses an existing malformed or unreadable file (FA-027), but a missing file still initializes an empty pass. Updates are serialized by a lock file and written temp-then-rename, so two writers no longer overwrite one another and a reader never sees a half-written ledger; a lock a crashed writer left behind is broken after its staleness window, which is a heuristic. A crash before a record is written now leaves an attempt intent that refuses the next pass instead of losing the spend silently, but nothing reconciles that intent automatically. The preflight and estimated route caps do not establish a hard provider-billing limit.

The agent path now checks logical model calls, and the reduced benchmark path performs the same type of check. The gated policy hash includes its action list, distinguishing new gated records from the earlier gate-only hash. Concurrent QA is now awaited before the plan stage completes. These changes alter the method and timing; historical results cannot be assumed comparable. The hash is not a complete fingerprint of the implementation or experiment.

## Historical results, not current-branch claims

The repository's `docs/EVALUATION-BENCHMARK.md` reports live runs against build `eb53631`, three repeats per task, with A as the single-agent baseline and C as the orchestrated configuration. We inspected the matching aggregate summaries in the separate pre-existing `BUILDASAAS/benchmark/.out/` directory, without rerunning the tasks or inspecting hidden answers. The summaries identify their executor as `live` and split as `test`; their recorded task-success and cost totals agree with the reported table:

| Set | Configuration | Runs | Task success | Recorded total cost |
|---|---:|---:|---:|---:|
| Original | A | 90 | 87/90 (96.7%) | $0.7718 |
| Original | C | 90 | 81/90 (90.0%) | $1.3899 |
| Multi-file | A | 33 | 30/33 (90.9%) | $0.9757 |
| Multi-file | C | 33 | 18/33 (54.5%) | $3.2760 |

The original document reports both preregistered superiority criteria **NOT MET**, with a paired bootstrap interval of [-16.7, +1.1] percentage points for original tasks and [-51.5, -18.2] for multi-file tasks. We have not independently recomputed those intervals, audited all per-task records, or established that the historical configurations are equivalent to the current application. The summaries say null results were retained rather than dropped (one in multi-file A, 15 in multi-file C, one in original A, five in original C); their semantics require further inspection before reconciling them with the documentation's measurement claims. Original A's summary records 12 `governance.policyViolationsExecuted`; the underlying metric and task evidence have not yet been audited, so this is a recorded metric, not a verified incident count.

The source files are gitignored and absent from this clean audit worktree; they remain in the original checkout and must not be deleted. SHA-256 of each inspected summary, to identify the local evidence:

| Local summary under `BUILDASAAS/benchmark/.out/` | SHA-256 |
|---|---|
| F-mf-A | `1b957df4c3e1e465a1782dabc60a0264bfb693ce1b96861f69606e622df3e9e5` |
| F-mf-C | `eecbd0bf5da24d2bd1c3827355aa07920159b475f16853859e106d84ee885f69` |
| F-orig-A | `1b6e37ec021bd67a9e1d1bc30656d8ad336a51068e77928388061a23d4c06c71` |
| F-orig-C | `e68d2c654e01fa4e6a1f71b3250035820984eb7b3d6f59bb895491680e6b781e` |

## Required current comparison — NOT RUN

Before any new live experiment, stabilize execution and freeze a development-only task set, model identities, prompts, tools, time and token budgets, retry policies and acceptance checks. Compare single agent and actual orchestration on the same tasks and underlying model, disclose any unequal tools or effective budgets, retain every attempted run and provider/infrastructure failure, and record per-task success, tests, cost, calls and duration. The repository contains a test split and freeze marker; a distinct held-out directory is absent in this branch. The original checkout has additional experimental data and must be treated separately. No final-test tuning or rerun is authorized by this preliminary audit.

On 2026-10-30, `node benchmark/dist/cli.js check` exited 0 in 2.37 seconds: split 20 development / 48 test tasks; checksums valid and freeze marker present. Its printed `AUTHORISED` line is a hypothetical gate decision: `benchmark/src/cli.ts` calls `authoriseRun` with `confirmed: true` and the required repeat count solely to test that decision. It is not an owner's confirmation or permission to run the test split. The command did not execute a live evaluation.
