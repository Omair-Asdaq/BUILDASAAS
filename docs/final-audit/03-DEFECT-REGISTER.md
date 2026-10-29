# Initial findings

## FA-008 — HIGH: duplicate attempt prematurely finalized a live run

**Confirmed and repaired for a contended effect; broader run ownership remains open.** In `packages/runtime/src/executor.ts`, a second attempt encountering an existing unapplied effect claim recorded `unresolved` as the run's first terminal verdict. The live owner could later complete successfully, but the guarded Postgres update retained `unresolved`; the owner also emitted a conflicting success event. The pre-fix deterministic PostgreSQL test `apps/worker/src/concurrency.integration.test.ts` held the owner inside its handler and failed because the stored run was `unresolved` rather than `running`. The fix records a deferred attempt and leaves the run open for the owner or later recovery; errors recording that observation also cannot close the run. The test now passes and confirms the owner can persist `succeeded`. A genuinely abandoned claim stays `running` until reconciliation; the current age-only reconciler remains unsafe (FA-001). This is not a lease or global exclusion: other stage interleavings, stale workers and retries still need investigation. Commit reference: see Git history.

## FA-007 — HIGH: status lookup could turn a database outage into false success

**Confirmed with simulated BullMQ; repaired locally, Redis integration NOT RUN.** In `packages/workflow/src/index.ts`, a configured `resolveRunStatus` previously swallowed errors and fell back to BullMQ delivery status; a completed job was mapped to `succeeded` even when the authoritative outcome was unavailable. A missing run row also fell back. Before the fix, `packages/workflow/src/status.test.ts` showed both cases returning `succeeded` when the fake queue reported completion. The engine now fails closed with a sanitized unavailable error on resolver failure and a not-found error when the authoritative row is absent. A persisted `failed` verdict remains authoritative. Workflow build/typecheck and unit tests pass (15 passed, 6 Redis tests skipped); see progress for commands. **Residual limitation:** with no resolver configured the method still reports queue delivery state, not a task verdict, for compatibility; callers must not treat it as proof of task success. The service-backed test and consumer behavior remain unverified. Commit reference: see Git history.

## FA-006 — HIGH: terminal run redelivery could execute new effects

**Confirmed and repaired locally; PostgreSQL integration NOT RUN.** `packages/memory/src/run-store.ts` previously ignored whether the guarded `start` update matched a row, and `InMemoryRunStore.start` likewise returned success for a terminal run. The executor therefore continued to authorize and execute a stage even though its run had already reached a terminal state. A new test with a failed run and an unclaimed stage failed before the fix: the stage ran and returned success. Both stores now reject the start, preventing the executor from reaching the stage. Missing Postgres records also fail closed. Test: `packages/runtime/src/idempotency.test.ts`; Postgres-specific row-count behavior is unit-tested with a fake pool in `packages/memory/src/run-store.test.ts`, with a real Postgres case added but skipped pending isolated services. Runtime/worker build, typecheck and offline tests passed (163/3 skipped and 121/16 skipped); memory typecheck and tests passed (72/38 skipped). See progress for commands. **Residual risk:** this does not prevent simultaneous attempts that both begin while status is running, nor fix FA-001; a terminal redelivery is rejected as a failed queue delivery rather than acknowledged as an idempotent no-op. Review producer paths and real Redis retry behavior. Commit reference: see Git history.

## FA-001 — HIGH: age-only reconciliation can terminalize live work

**Status:** confirmed by source inspection and a simulated store; operational reproduction and regression test NOT RUN. **Confidence:** high in the control-flow finding, not yet measured in a live deployment.

`packages/memory/src/run-store.ts:159` selects pending and running records by `requested_at` alone. `packages/memory/src/reconcile.ts:53` resolves them as `unresolved`, and `apps/worker/src/reconcile-job.ts:8` sets the threshold to ten minutes. No queue-state or lease check appears on that path. Thus a queued job older than the threshold, or a live execution on another worker, is eligible for terminalization. `PostgresRunStore.finish` only updates pending/running records, so a subsequent actual result cannot replace the premature terminal status; `packages/runtime/src/executor.ts:345` nevertheless emits its own completion event. This can make recorded status disagree with ongoing work or later events.

**Expected:** never infer job loss or worker death from age alone; do not terminalize work that can still run. **Reproduction:** create an old pending/running row with a live or waiting job and run the sweep; a service-backed reproduction remains outstanding. **Root cause:** age is used as a liveness proof. **Fix candidate:** establish a reliable queue/worker liveness and concurrency protocol before terminalization; queue lookup alone has races and must not be presented as a complete fix. **Risk:** incorrect recovery or leaving lost runs pending. **Test:** add deterministic race and live service integration coverage. **Commit:** none.

Simulated reproduction: Node 24.15.0 imported `packages/memory/dist/reconcile.js`, supplied a fake store returning an old `running` record with one unapplied effect, and observed `resolve('active', 'unresolved', ...)`; exit 0. This exercises the real reconciliation function but does not establish the timing of a real BullMQ delivery.

## FA-002 — HIGH: concurrent submissions with the same ID

Previously `apps/api/src/app.ts` performed a separate read before submission, while `packages/memory/src/run-store.ts` silently ignored a conflicting insert. Concurrent requests could pass the read and both be accepted despite only one run ID. A dispatch regression using a simulated intent store failed on the original code: a duplicate request was enqueued. The fix uses `requestNew`, an atomic `INSERT ... ON CONFLICT DO NOTHING` whose row count determines ownership; `startRun` refuses the loser before enqueueing and the API returns HTTP 409. An in-memory concurrent API test, a concurrent producer test and a fake-pool test pass. A real concurrent Postgres test was added but is **SKIPPED**, so database behavior has not yet been validated in this environment. Existing internal `request` semantics are retained. Queue insertion can still fail after successful reservation (FA-003); the payload is not durably stored and the same ID cannot be submitted again. Commit reference: see Git history.

## FA-003 — HIGH risk: enqueue after intent is not atomic

`apps/orchestrator/src/index.ts:85` writes before enqueueing. Queue failure leaves an intent without a job; the request itself is carried in the job, so no request payload is retained by this path for automatic re-enqueue. Reconciliation is detection/terminalization, not replay. Failure injection NOT RUN. Confidence: high in source ordering; operational impact unverified.

## FA-004 — HIGH risk: no demonstrated cancellation path

The persisted statuses in `packages/memory/src/run-store.ts:9` do not include cancelled; initial search found no run-cancel route or executor cancellation propagation. Full audit and live cancellation test NOT RUN. Do not claim cancellation is supported.

## FA-005 — MEDIUM: startup documentation disagrees with package engine

`README.md` Getting started said Node >=20 while root `package.json` requires Node `^22.22.2 || >=24.15.0`. Corrected the README to match the engine and pinned package-manager version. `node scripts/verify-docs.mjs`: PASS, exit 0; this checks code-owned documentation claims, not installation on every supported Node version. Commit reference: see Git history.

Historical benchmark results in `docs/EVALUATION-BENCHMARK.md:1200` report both preregistered superiority criteria NOT MET; they have not been independently reproduced in this audit.
