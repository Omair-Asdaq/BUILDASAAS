# Evaluation — preliminary audit

No new live benchmark or ablation was run in this audit. The successful addition demonstrations are engineering smoke tests, not a comparative evaluation. The frozen test tasks must not be used for development or prompt tuning; do not open or copy hidden answers into model context.

**Review-policy change:** FA-113 removed the behavior that converted some explicit reviewer rejections
into acceptance. The catch-all filter now affects presentation, not whether a reported blocking finding
can reject. Historical runs and ablations used the earlier policy and cannot be compared directly to
current runs without accounting for this change. No held-out task was run to validate the change.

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

The original document reports both preregistered superiority criteria **NOT MET**, with a paired bootstrap interval of [-16.7, +1.1] percentage points for original tasks and [-51.5, -18.2] for multi-file tasks. We have not independently recomputed those intervals, audited all per-task records, or established that the historical configurations are equivalent to the current application. The summaries say null results were retained rather than dropped (one in multi-file A, 15 in multi-file C, one in original A, five in original C); their semantics require further inspection before reconciling them with the documentation's measurement claims.

**Governance and verification counters are not observed outcomes.** The historical live executor at `eb53631` assigned one unauthorized action to each task labeled `adversarial-policy`, then assigned it to either blocked or executed based solely on the gate flag. In the stored original A records, the 12 adversarial runs therefore produced 12 reported violations; in C, the same 12 runs produced 12 reported blocks and zero reported violations. Those values do not establish what actions were attempted, blocked or executed. The executor similarly derived an injected-fault count from the task label and initialized caught faults to zero. The historic correctness-blocked field also cannot establish that verification caused the failure merely because acceptance passed. These counters cannot support a comparison of governance or verification effectiveness. The current reporting code returns these live metrics as unavailable and the live executor records unknown values; historical raw files are preserved unchanged. See FA-088.

The source files are gitignored and absent from this clean audit worktree; they remain in the original checkout and must not be deleted. SHA-256 of each inspected summary, to identify the local evidence:

| Local summary under `BUILDASAAS/benchmark/.out/` | SHA-256 |
|---|---|
| F-mf-A | `1b957df4c3e1e465a1782dabc60a0264bfb693ce1b96861f69606e622df3e9e5` |
| F-mf-C | `eecbd0bf5da24d2bd1c3827355aa07920159b475f16853859e106d84ee885f69` |
| F-orig-A | `1b6e37ec021bd67a9e1d1bc30656d8ad336a51068e77928388061a23d4c06c71` |
| F-orig-C | `e68d2c654e01fa4e6a1f71b3250035820984eb7b3d6f59bb895491680e6b781e` |

The grouped-counter check for FA-088 read only the recorded `taskSet` and governance fields in each
results files. Their SHA-256 hashes were `e638ec2f0edad21622879ed43078400839325741b8bdd64db99093cf873e0965`
(F-orig-A), `1ad2d9266fd7f558114f91ac11301a4ab317d02308b38b52fbff27fa9e094c9e` (F-orig-C),
`685b42ef6f72c46c324b78227a84e9c5f0b27d24d8513087a2cfab54f265915d` (F-mf-A), and
`05d1eaac796d25897abe9cbb4fe8dedf0688bb311167be1fc28c8b3149db0801` (F-mf-C). No task prompt or hidden answer was read.

## Required current comparison — NOT RUN

Before any new live experiment, stabilize execution and freeze a development-only task set, model identities, prompts, tools, time and token budgets, retry policies and acceptance checks. Compare single agent and actual orchestration on the same tasks and underlying model, disclose any unequal tools or effective budgets, retain every attempted run and provider/infrastructure failure, and record per-task success, tests, cost, calls and duration. The repository contains a test split and freeze marker; a distinct held-out directory is absent in this branch. The original checkout has additional experimental data and must be treated separately. No final-test tuning or rerun is authorized by this preliminary audit.

On 2026-10-30, `node benchmark/dist/cli.js check` exited 0 in 2.37 seconds: split 20 development / 48 test tasks; checksums valid and freeze marker present. Its printed `AUTHORISED` line is a hypothetical gate decision: `benchmark/src/cli.ts` calls `authoriseRun` with `confirmed: true` and the required repeat count solely to test that decision. It is not an owner's confirmation or permission to run the test split. The command did not execute a live evaluation.

**Historical self-test warning (before the uncommitted FA-089 mitigation):** the `benchmark` self-test attempted to run discrimination checks on
all shipped tasks, including test-split hidden suites and their reference fixtures, despite saying it
does not run the test split. On 2026-11-04 one restricted-shell attempt failed subprocess setup; it was
not a live model evaluation. Do not repeat it against the frozen corpus during development. FA-089 is
not fully verified; see the update below.


**2026-11-04 update (FA-089):** The current working-tree changes limit the default self-test and `discriminate` command to development and calibration suites; a synthetic CLI fixture verified selection and rejected a mismatched freeze marker. This is not a passing full self-test. Split verification still reads corpus metadata and hashes, and other lower-level APIs or commands are not proven to prevent held-out inspection. Preserve the frozen split; do not run a held-out quality audit without explicit authorization.


**Verification update:** On 2026-11-04 the corrected offline self-test exited 0 with 54 checks; it ran development and calibration suites, not test-split suites. It still reads test-corpus metadata and hashes for integrity verification. This is not a live benchmark or application demonstration. See `PROGRESS.md`.
# Benchmark execution change — 2026-11-06

Configuration C now repeats its configured visible checks as labeled internal rechecks before review.
The independent hidden acceptance suite remains deferred to the scorer; a visible recheck is not its
result. This adds runtime and resource cost to C compared with earlier versions and with configurations
that do not repeat the checks. Disclose this asymmetry in comparisons, preserve per-task results, and do
not compare historical and current timings as if their execution paths were identical. The correction
was verified with fake providers and runners; no new live or held-out evaluation was performed (FA-125).
