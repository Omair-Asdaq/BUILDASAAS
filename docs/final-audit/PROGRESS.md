# Audit progress

## 2026-11-07 — snapshot mutable worker delivery requests

- Base `0dddbc0`, branch `final-audit`. FA-140: the processor now snapshots the JSON request before asynchronous hooks and execution. A fake hook changing the caller's original actor/stage cannot change policy inputs or the stage run. In an isolated PostgreSQL fixture, the caller's original object was changed immediately after strict durable identity verification; the original fake handler ran and the altered handler did not. The snapshot does not fence trusted code that mutates the executor's own copy, authenticate legacy deliveries or prove real queue behavior.
- Windows / Node 24.15.0: worker processor/maintenance tests PASS exit 0, 14 tests, 4.17s; worker typecheck and targeted lint PASS. The first targeted run FAILed one assertion and typecheck because the in-memory sink omits actor; the corrected test observes policy inputs. With `BUILDASAAS_BOUND_START_FIXTURE=1` on isolated PostgreSQL 18, worker `bound-start.integration.test.ts` PASS exit 0, 2 tests, final duration 7.59s. Identified fixture stopped and data retained. No Redis, live model or production service used.
- FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Docker authorization and shared-budget scope remain pending. Next: isolated real queue/bootstrap testing, shared spending and worker ownership.

## 2026-11-07 — ambiguous maintenance/run envelopes

- Base `7ce72a7`, branch `final-audit`. FA-139: the worker now rejects a queue item that names a registered maintenance job while also carrying a run request, instead of silently choosing maintenance. Fake-processor tests verify neither maintenance nor run hooks execute; ordinary named-job and run cases remain covered. This does not authenticate maintenance jobs or bind legacy run payloads.
- Windows / Node 24.15.0: in `apps/worker`, the command below PASS exit 0, 13 tests in 2 files, 3.58s. The third named test file was absent, so it contributed no test. Worker typecheck and targeted lint PASS exit 0. No Redis, database, model or production service was used.

  ```text
  node ../../node_modules/vitest/vitest.mjs run src/processor.test.ts src/maintenance.test.ts src/reconcile-job.test.ts --maxWorkers=1 --minWorkers=1
  ```
- FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Docker authorization and shared-budget scope remain pending. Next: isolated real queue/bootstrap testing, shared spending and worker ownership.

## 2026-11-07 — orchestrator regression and session context

- At `bb3b6c7`, branch `final-audit`, Windows / Node 24.15.0, with fixture/integration/Docker/DB/Redis gates cleared, `LIVE_MODEL=0` and `NODE_OPTIONS=--max-old-space-size=512`, ran `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` in `apps/orchestrator`: PASS exit 0, 44 tests, 3 skipped, 18.13s. The skipped tests need real services; no live model, Redis or production service was used. The earlier stitched repository checkpoint predates FA-138.
- Added a dated handoff at the top of the workspace-level `context.md` outside this repository, preserving its earlier notes and directing future sessions to this audit's progress and readiness records. That workspace file is not part of this repository commit. An initial attempt to update it failed due to shell quoting; the subsequent patch succeeded.
- FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Docker-start authorization and shared-budget scope remain pending. Next: isolated full migration and real queue/bootstrap, shared spending and ownership-aware recovery.

## 2026-11-07 — orchestrator unknown model pricing

- Base `0cfab98`, branch `final-audit`. FA-138: the orchestrator gateway no longer supplies implicit zero rates when model pricing is absent. A fake provider's first uncached response now reports unknown cost; an explicit configured rate is still used and a cache hit remains zero. This does not enforce a shared budget or establish provider billing.
- Windows / Node 24.15.0: in `apps/orchestrator`, `node ../../node_modules/vitest/vitest.mjs run src/gateway.test.ts src/workers.test.ts --maxWorkers=1 --minWorkers=1` PASS exit 0, 14 tests, 13.35s. Orchestrator typecheck and targeted lint PASS. `corepack pnpm exec turbo run build --filter=@buildasaas/api --concurrency=2 --force` PASS exit 0, 17 tasks, 54.097s. Fake transports only; no model call, Redis or production service. The prior full offline checkpoint predates this change.
- FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Docker authorization and shared-budget scope remain pending. Next: isolated full migrations and real queue, shared spending and worker ownership.

## 2026-11-07 — API and orchestrator migration refusal

- Base `565d90e`, branch `final-audit`. With `BUILDASAAS_MIGRATION_BOUNDARY_FIXTURE=1` against isolated PostgreSQL 18 at `127.0.0.1:55435/precision_after`, ran `node ../../node_modules/vitest/vitest.mjs run src/migration-preflight.integration.test.ts --maxWorkers=1 --minWorkers=1` separately in `apps/api` and `apps/orchestrator`: API PASS exit 0, 1 test, 6.71s; orchestrator PASS exit 0, 1 test, 5.23s. Both actual bootstrap functions refused unguarded existing effect tables before Redis/model use and created no migration table. Each test removed its own uniquely generated schema. API/orchestrator typechecks and targeted lint PASS exit 0. Identified PostgreSQL fixture stopped and retained.
- These tests establish only refusal, not successful service startup, full fresh migrations, Redis operation or actual mixed-version behavior. The drain attestation remains operator-supplied, not a fence; FA-097 stays OPEN. FA-054, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Next: isolated full migrations and real queue/bootstrap, shared spending and worker ownership.

## 2026-11-07 — worker bootstrap migration refusal

- Base `3ad6128`, branch `final-audit`. Extended the isolated migration boundary test to call the actual `bootstrapWorker` with a uniquely created schema holding an unguarded effect table and no attestation. Bootstrap refused at the migration preflight before reaching an intentionally unavailable loopback Redis endpoint, and did not create migration history. The test removed only its own uniquely named schema. It does not prove successful bootstrap, API/orchestrator preflight behavior, full migration, actual Redis or mixed-version rollout.
- Windows / Node 24.15.0, isolated PostgreSQL 18 `127.0.0.1:55435/precision_after`: with `BUILDASAAS_MIGRATION_BOUNDARY_FIXTURE=1`, `node ../../node_modules/vitest/vitest.mjs run src/migration-boundary.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` PASS exit 0, 2 tests, 2.63s. Memory build, worker typecheck and targeted lint PASS exit 0. Identified PostgreSQL fixture stopped and data retained. No model or production service used.
- FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Docker authorization and shared-budget scope remain pending. Next: isolated full migrations and successful real queue/bootstrap, shared spending and worker ownership.

## 2026-11-07 — migration lock release with real PostgreSQL

- Base `8e8463e`, branch `final-audit`. FA-137 follow-up: an isolated fixture injected failure before the real client's advisory unlock. `runMigrations` discarded that pool client and a different PostgreSQL backend acquired the same advisory lock. Temporary tables held premarked migration IDs; no application migration was run. This tests an injected client-layer failure, not a network partition or the full migration chain.
- Windows / Node 24.15.0, isolated PostgreSQL 18 `127.0.0.1:55435/precision_after`: with `BUILDASAAS_MIGRATION_CLEANUP_FIXTURE=1`, `node ../../node_modules/vitest/vitest.mjs run src/migration-cleanup.integration.test.ts src/migrate.test.ts --maxWorkers=1 --minWorkers=1` in `packages/memory` PASS exit 0, 6 tests, 1.31s. Memory typecheck and targeted lint PASS exit 0. Identified PostgreSQL fixture stopped and data retained. No Redis, Docker, live model or production service used.
- FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Docker authorization and shared-budget scope are pending. Next: isolated full migrations and real queue, shared spending and worker ownership.

## 2026-11-07 — migration session cleanup

- Base `548dd5e`, branch `final-audit`. FA-137: if advisory unlock or timeout reset fails, the migrator now returns the client with an error so the PostgreSQL pool discards it; all cleanup steps are attempted and the original migration outcome/error is preserved. Fake-pool tests cover each cleanup failure and successful cleanup. No real database fault was induced.
- Windows / Node 24.15.0: in `packages/memory`, `node ../../node_modules/vitest/vitest.mjs run src/migrate.test.ts --maxWorkers=1 --minWorkers=1` PASS exit 0, 5 tests, 0.444s; memory typecheck and targeted lint PASS exit 0. The standard PostgreSQL 18 installation did not show `vector.control` or `vector.dll` at its expected paths, so a full fresh pgvector migration chain was NOT RUN; a wider recursive local search was interrupted and is not exhaustive. No Docker, Redis, live model or production database was used.
- FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Docker authorization and shared-budget scope remain pending. Next: isolated full migrations and real queue, shared spending and worker ownership.

## 2026-11-07 — migration 0021 preflight attestation

- Base `7cebaf2`, branch `final-audit`. FA-097 mitigation: the shared migrator refuses before migration DDL when an existing `stage_effect` table lacks recorded `0021`, unless the caller attests incompatible writers have been drained. API, orchestrator and worker supply the explicit `MIGRATION_EFFECT_EPOCH_DRAINED=1` setting. A fresh database with no effect table does not require it; a partial failed installation may. This is operator attestation, not an automatic queue check or fence; old processes and migration runners can bypass it. FA-097 remains OPEN.
- Windows / Node 24.15.0: `corepack pnpm exec turbo run build --filter=@buildasaas/worker --filter=@buildasaas/api --filter=@buildasaas/orchestrator --concurrency=2 --force` PASS exit 0, 20 tasks, 37.486s. Worker main/drain PASS 22 tests, orchestrator main/config PASS 12 tests; targeted lint and docs check PASS. With `BUILDASAAS_MIGRATION_BOUNDARY_FIXTURE=1` and isolated PostgreSQL 18, worker `migration-boundary.integration.test.ts` PASS exit 0, 1 test, final duration 1.24s. The rolled-back unique schemas tested refusal, attestation, repeat startup, no effect table with migrations premarked, and an untracked effect table. The full fresh migration chain and real mixed-version rollout were NOT RUN. Identified fixture stopped and retained. No Redis, model or production service was used.
- FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Docker authorization and shared-budget scope remain pending. Next: isolated full migration and real queue tests, mixed-version coordination, shared spending and worker ownership.

## 2026-11-07 — invalid queue drain counts

- Base `4ddb400`, branch `final-audit`. FA-136: `assertQueueDrained` now refuses negative, fractional, non-finite or unsafe counts instead of treating them as an empty queue. Fake-probe tests check both fields and that the epoch is not adopted. This does not address the pre-migration ordering defect (FA-097), late old-worker connections or actual Redis behavior.
- Windows / Node 24.15.0: in `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/drain.test.ts --maxWorkers=1 --minWorkers=1` PASS exit 0, 15 tests, 0.936s; worker typecheck and targeted lint PASS exit 0. No Redis, database, model or production service was used. The stitched offline checkpoint predates this change; no full suite was rerun.
- FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Docker authorization and shared-budget scope remain pending; next priority remains isolated real queue/bootstrap testing, shared spending and ownership-aware recovery.

## 2026-11-07 — remaining offline package suites

- Base `aefc575`, branch `final-audit`. Compared every workspace manifest declaring a test script against the completed package summaries in `.audit-offline-20261107-rerun.log`: API and worker were the only two without a summary before interruption. With `LIVE_MODEL=0`, integration/fixture/Docker/DB/Redis gates cleared and `NODE_OPTIONS=--max-old-space-size=512`, ran `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` separately in each package on Windows / Node 24.15.0. API PASS exit 0: 63 tests, 7 skipped, 10.90s. Worker PASS exit 0: 261 tests, 80 skipped, 31.99s. Logs: `.audit-offline-api-20261107.log` and `.audit-offline-worker-20261107.log` (local ignored artifacts).
- Across the prior 25 completed package summaries and these two separate commands: 27 package summaries, 1,913 passed and 227 skipped. This is a stitched offline checkpoint, not a successful single `pnpm verify` or proof of service-backed behavior; the original full command was interrupted and live model tests were excluded. No Redis, Docker, external model or production service was used. FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Next: obtain Docker permission for isolated full-service tests, define shared spend scope and address worker ownership.

## 2026-11-07 — offline checkpoint and cancellation test correction

- Base `942ddd2`, branch `final-audit`. With integration/Docker/fixture environment gates cleared and `LIVE_MODEL=0`, `corepack pnpm exec turbo run test --concurrency=1 --force -- --maxWorkers=1 --minWorkers=1` initially FAIL exit 1 after 134.7s, 35 successful/39 tasks: agent-runtime's in-flight cancellation test saw zero provider calls. The test announced provider entry before the provider was actually invoked; the later gateway pre-call abort check exposed that ordering. Moved the test signal into the fake adapter's `complete`, so the assertion still requires an actual fake-provider call and the same abort signal. Focused `mesh-abort.test.ts` PASS exit 0, 7 tests; agent-runtime typecheck and lint PASS.
- Reran the same uncached offline command with the same gates: agent-runtime PASS 120 tests; memory PASS 101 / SKIP 103; benchmark PASS 348 / SKIP 8 in 268.05s. During slow benchmark execution only about 373 MB physical memory was free. The checkpoint was interrupted with Ctrl-C for resource pressure after the benchmark completed and while later packages were still running: overall INCOMPLETE, exit 1, no full-suite verdict. The preserved logs are `.audit-offline-20261107.log` and `.audit-offline-20261107-rerun.log` (local ignored artifacts). No real model, Redis or Docker run was used. Remaining packages in the interrupted run are NOT RUN, not passes.
- FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Explicit Docker-start authorization and shared-budget scope were requested and remain pending. Next: complete the offline gate when resources permit, isolated real queue/bootstrap testing, and shared spending/ownership work.

## 2026-11-07 — scope-rejection event regression

- Base `3b9bf28`, branch `final-audit`. Source inspection found that `boot.integration.test.ts` still expected the pre-`8120d34` scope-rejection timeline, omitting the new atomic `run.finished` event. Updated the service-test expectation to include a failed terminal event before `run.scope_mismatch`; this is an intended event added by the earlier atomicity change, not a change to the authorization decision.
- Windows / Node 24.15.0: worker typecheck and targeted lint PASS exit 0. With `BUILDASAAS_BOUND_START_FIXTURE=1` and isolated PostgreSQL 18, worker `bound-start.integration.test.ts` PASS exit 0, 2 tests, 2.62s. Its fake-handler scope mismatch produced a persisted failed terminal event and did not call the handler; the scope diagnostic was captured by a separate in-memory sink. The real bootstrap integration test was NOT RUN because Redis and isolated full-schema services were unavailable. Identified PostgreSQL fixture stopped and data retained. No model call used.
- FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Docker engine start requires explicit authorization because existing restart-policy containers could start; request pending. Next: isolated real queue/bootstrap validation, shared spending and ownership-aware recovery.

## 2026-11-07 — recover cancellation racing the default start

- Base `ba6e21c`, branch `final-audit`. After a default start error, the executor tries its atomic pre-start cancellation boundary; that boundary accepts only a pending row with cancellation recorded. When it refuses or fails, the original start error is preserved. An isolated fake-handler processor fixture injected cancellation between the read and start on the final delivery: the row became canceled, one event was recorded, and no stage started. This does not authenticate legacy deliveries, fence active workers, or prove real queue and lost-response behavior.
- Windows / Node 24.15.0: uncached worker/dependency build PASS exit 0, 15 tasks, 49.776s; runtime executor/idempotency PASS exit 0, 88 tests, 5.32s; worker typecheck and targeted lint PASS exit 0. With `BUILDASAAS_BOUND_START_FIXTURE=1` on isolated PostgreSQL 18 `127.0.0.1:55435/precision_after`, worker `bound-start.integration.test.ts` PASS exit 0, 2 tests, 8.95s. Identified fixture stopped and data retained. No Redis, live model or production service was used.
- FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Next: real queue validation, shared spending and ownership-aware recovery.

## 2026-11-07 — guard default start against cancellation

- Base `5f5dad2`, branch `final-audit`. FA-135: `PostgresRunStore.start` now refuses a row with cancellation already recorded. An isolated two-session fixture observed start waiting behind a cancellation transaction, then refusing it and leaving the run pending. A last delivery may leave that pending run for operator recovery; this does not stop work that already started or authenticate the delivery.
- Windows / Node 24.15.0: uncached worker/dependency build PASS exit 0, 15 tasks, 59.984s; memory `run-store.test.ts` PASS exit 0, 15 tests; worker typecheck and targeted lint PASS exit 0. With `BUILDASAAS_BOUND_START_FIXTURE=1` and isolated PostgreSQL 18 loopback fixture, worker `bound-start.integration.test.ts` initially FAIL exit 1 because the minimal schema lacked `dispatch_options`; after adding that column, PASS exit 0, 2 tests, 5.60s. No Redis, real API/worker or model was used.
- Correction to prior entry: an unprivileged `pg_ctl status` reported no server, but an escalated process inspection on this turn found the prior identified fixture PID 18152 still running. The attempted start did not replace it; after testing, that exact identified fixture was stopped successfully and its data retained. FA-054, FA-097, FA-100, FA-131, FA-132, FA-134 and FA-135 remain open; readiness NOT READY. Next: actual queue validation, shared spending, worker ownership and recovery.

## 2026-11-07 — guard pre-start cancellation against running work

- Base `8120d34`, branch `final-audit`. FA-134: the legacy worker's atomic pre-start cancellation now updates only a still-pending row with recorded cancellation; a running row is refused without a terminal event. The pre-start option also requires a canceled verdict. This does not stop in-flight work or authenticate the queued request.
- Windows / Node 24.15.0: uncached worker/dependency build PASS exit 0, 15 tasks, 24.858s; runtime executor/idempotency PASS exit 0, 87 tests, 2.44s; worker typecheck and targeted lint PASS exit 0. With `BUILDASAAS_BOUND_START_FIXTURE=1` on isolated PostgreSQL 18 at `127.0.0.1:55435/precision_after`, worker `bound-start.integration.test.ts` PASS exit 0, 2 tests, 2.86s. Fake-processor and two-connection fixtures verify that a canceled running row remains running with no cancellation event; pending cancellation still succeeds. No Redis, actual worker bootstrap or live external effect was used.
- Attempted to stop the identified fixture after tests; automatic approval review did not execute the stop due to a usage limit. At the next check `pg_ctl status -D .audit-isolated-pg18-20261103` reported no server running; its data is retained. The stop's cause was not established. FA-054, FA-097, FA-100, FA-131, FA-132 and FA-134 remain open; readiness NOT READY. Next: real queue and mixed-version testing, shared-spend enforcement, and ownership-aware recovery.

## 2026-11-06 — atomic terminal events for the default worker

- Base `7c8281d`, branch `final-audit`. Added `finishWithEvent` and wired the default worker's executor to use it for normal terminal verdicts, pre-start cancellation, scope refusals and final-attempt infrastructure errors. The update and chained terminal event commit together; failed writes have no fallback to a separate finish. The scope-specific diagnostic still appends separately. This unbound path does not authenticate queued payloads or fence workers. Other runtime users and older workers may retain separate writes; FA-100 and FA-131 remain OPEN.
- Windows / Node 24.15.0: uncached worker/dependency build PASS exit 0, 15 tasks, 23.041s; runtime executor/idempotency PASS exit 0, 87 tests, 4.59s; worker bound-start/main/processor PASS exit 0, 18 tests, 2.98s; worker typecheck and targeted lint PASS exit 0. With `BUILDASAAS_BOUND_START_FIXTURE=1`, isolated PostgreSQL 18 `127.0.0.1:55435/precision_after`, the worker `bound-start.integration.test.ts` PASS exit 0, 2 tests, 4.57s. A fake-handler processor with an injected terminal-event failure stayed `running`; normal completion and pending cancellation produced terminal events. No Redis, real worker bootstrap or model was used. Identified PostgreSQL fixture stopped; data retained.
- FA-054, FA-097, FA-100, FA-131 and FA-132 remain open; readiness NOT READY. Next: real queue and mixed-version verification, ownership-aware recovery, shared spending and migration coordination.

## 2026-11-06 — cancellation guard in default finish

- Base `b1fee55`, branch `final-audit`. The default PostgreSQL `finish` now refuses `succeeded` if cancellation was already committed, matching the experimental strict guard. A fixture injected cancellation before the final-attempt fake processor's finish and observed `unresolved`; two PostgreSQL sessions verified the success update waits behind cancellation and refuses after its commit. This does not make legacy state and event writes atomic, establish worker ownership, or prove real queue recovery.
- Windows / Node 24.15.0: uncached worker dependency build PASS exit 0, 15 tasks, 27.399s; memory `run-store.test.ts` PASS exit 0, 15 tests; worker typecheck and targeted lint PASS exit 0. With `BUILDASAAS_BOUND_START_FIXTURE=1` and isolated PostgreSQL at `127.0.0.1:55435/precision_after`, `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` PASS exit 0, 2 tests, final duration 1.98s. The fixture used fake handlers and direct cancellation SQL, not the real API or Redis. The identified PostgreSQL fixture was stopped and its data retained.
- FA-132 remains PARTIALLY MITIGATED; FA-054, FA-097, FA-100 and FA-131 remain open. Next: shared spending enforcement, ownership-aware retry recovery and isolated real queue validation. Readiness NOT READY.

## 2026-11-06 — model gateway package regression checkpoint

- Base `f8294ab`, branch `final-audit`. On Windows / Node 24.15.0, with `LIVE_MODEL=0`, ran `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` in `packages/model-gateway`: PASS exit 0, 10 files and 211 tests, Vitest duration 7.86s. The package configuration excluded `live.test.ts`; it was NOT RUN, not a live pass. This suite uses fakes and local test infrastructure; no model call or billing occurred.
- Inspected the reservation boundary: `PostgresReservationStore.open` inserts a hold but has no shared budget check or cross-worker serialization, and the worker restores only open holds into process-local caps. A shared lifetime or periodic cap needs explicit accounting scope, behavior for unpriced/open/settled historical rows, concurrent settlement and reset policy, and mixed-version enforcement. FA-054 remains OPEN; do not represent the local cap as the authorized aggregate budget.
- Docker client could not find its engine socket in the sandbox; no Docker service was started. Previous inspection found no local Redis binary or listener; isolated real queue testing remains outstanding. FA-097, FA-100, FA-131 and FA-132 remain open and readiness NOT READY.

## 2026-11-06 — model cancellation before provider invocation

- Base `9385466`, branch `final-audit`. FA-133: the completion and streaming paths now recheck abort after their asynchronous provider guard and after the durable hold opens. If aborted before invocation, the local reservations and durable hold are released through the existing cleanup path. This does not provide shared spend control or terminate a provider call already started.
- Windows / Node 24.15.0. In `packages/model-gateway`, `node ../../node_modules/vitest/vitest.mjs run src/reservation-holds.test.ts src/stream.test.ts --maxWorkers=1 --minWorkers=1`: PASS exit 0, 46 tests, final duration 1.37s; fake providers and fake reservation store only. Gateway typecheck and targeted lint PASS exit 0. An earlier lint run failed two test generator `require-await` checks; corrected before final checks. No real model, provider account, PostgreSQL, Redis or charge was used.
- FA-054, FA-097, FA-100, FA-131 and FA-132 remain open; readiness NOT READY. Next: implement a defined shared-spend policy and atomic durable reservation, obtain isolated queue services, and establish safe ownership/recovery.

## 2026-11-06 — manual recovery of strict cancellation fixture

- Base `219787c`, branch `final-audit`. Extended the isolated fixture to pass the reproduced canceled-running state through the real `PostgresRunStore.resolveStalled` transaction with an operator attestation. It recorded `unresolved`, one recovery event and one unfinished claim, which remained untouched. The API delegates to this store method; the HTTP route and actual worker termination were not exercised in this scenario. Updated the runbook with the manual recovery boundary and explicit evidence requirement; automatic recovery and ownership remain open.
- Windows / Node 24.15.0, `BUILDASAAS_BOUND_START_FIXTURE=1`, isolated PostgreSQL 18 at `127.0.0.1:55435/precision_after`: `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` PASS exit 0, 2 tests, 5.21s. Worker typecheck and targeted lint PASS exit 0. Identified fixture process stopped and data retained. No Redis, real queue, model, or production service used.
- FA-132 remains PARTIALLY MITIGATED; FA-054, FA-097, FA-100 and FA-131 remain open. Next: ownership-aware recovery, isolated real queue execution, and a shared spending-control design. Readiness NOT READY.

## 2026-11-06 — strict cancellation concurrency and retry

- Base `691dec0`, branch `final-audit`. An isolated PostgreSQL 18 fixture used separate connections and confirmed that strict success waited behind an uncommitted cancellation, then was refused after cancellation committed; no terminal event was written. The fixture checked the specific refusal, not merely any error.
- A fake processor test confirmed an unresolved recovery gap: cancellation injected before a non-final finish makes that attempt fail, the subsequent strict delivery is refused, and the row stays `running`. No real Redis/BullMQ retry, production workload or external effect was used; a safe fix must account for another live attempt rather than terminalizing blindly.
- Windows / Node 24.15.0, `BUILDASAAS_BOUND_START_FIXTURE=1`, dedicated PostgreSQL loopback fixture: `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` PASS exit 0, 2 tests, final run 2.00s. Worker typecheck and targeted lint passed before the final assertion strengthening; the changed assertion was exercised by the final fixture run. Identified PostgreSQL process was stopped and its data retained.
- FA-132 remains PARTIALLY MITIGATED; legacy behavior, strict retry recovery and worker ownership remain open. Next: design safe ownership and recovery, exercise actual queue behavior in isolated infrastructure, and address FA-054 and FA-097. Readiness NOT READY.

## 2026-11-06 — strict cancellation and success race

- Base `192158b`, branch `final-audit`. FA-132: strict finish now refuses success if cancellation was committed before its update. On the final-attempt path, the existing handler attempts an atomic unresolved verdict. This does not alter legacy mode or guarantee that already-running effects stop.
- Windows, Node 24.15.0: `corepack pnpm exec turbo run build --filter=@buildasaas/worker --concurrency=2 --force` PASS exit 0, 15 tasks, 23.911s; worker typecheck and targeted lint PASS exit 0. With `BUILDASAAS_BOUND_START_FIXTURE=1` and dedicated loopback PostgreSQL 18, `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` PASS exit 0, 2 tests, 3.18s. The fixture injected cancellation via SQL immediately before strict finish; the final-attempt fake processor ended unresolved. It did not use Redis, real worker bootstrap, separate concurrent cancellation or external effects. Identified PostgreSQL fixture stopped; data retained.
- A recursive search of the workspace, Program Files and ProgramData found no `redis-server.exe`; the search exited 1 and access errors were suppressed, so this is not exhaustive. FA-054, FA-097, FA-100, FA-131 and FA-132 remain open; readiness NOT READY. Next: verify a separate-session cancellation race and real queue retries with isolated services, then address rollout and shared spending.

## 2026-11-06 — current-state and service availability check

- Base `a0dadae`, branch `final-audit`. The prior turn committed the experimental strict terminal transaction; it did not resolve legacy-mode atomicity, worker fencing or a live queue run. Corrected stale source comments and the readiness report to reflect the strict start and finish integration without changing its verdict.
- Read-only host inspection found no `redis-server` or `redis-cli` on PATH and no listener on port 6379. `wsl.exe --list --quiet` initially exited 1 with access denied inside the sandbox; an escalated read-only enumeration exited 0 and listed only `docker-desktop`. No Docker engine or unrelated service was started. These observations do not prove Redis is absent from all locations or that no isolated service can be provisioned.
- Next: obtain an isolated Redis and migration-compatible PostgreSQL environment, test actual worker/queue bootstrap and failure paths, then address the open migration coordination and shared-spending controls. Retention and legacy migration decisions remain unresolved; readiness remains NOT READY.

## 2026-11-06 — strict terminal transaction wiring

- Branch `final-audit`, base `6386fef`. The experimental `WORKER_DELIVERY_IDENTITY=strict` path now supplies both bound-start and bound-finish callbacks to the executor. Normal terminal verdicts, scope refusal and final-attempt infrastructure failures use the transactional bound finish; a failure there never falls back to unbound `runs.finish`. The scope-specific diagnostic event still appends separately after the terminal event. Legacy mode remains the default and retains separate terminal writes; FA-131 and FA-100 remain OPEN.
- Windows / Node 24.15.0. `corepack pnpm exec turbo run build --filter=@buildasaas/worker --concurrency=2 --force`: PASS exit 0, 15 tasks / zero cached, 18.358s. In `packages/runtime`, executor/idempotency tests: PASS exit 0, 87 tests, 2.17s Vitest duration. In `apps/worker`, bound-start/main/processor tests: PASS exit 0, 18 tests, 2.81s Vitest duration. Runtime/worker typechecks and targeted lint passed.
- With `BUILDASAAS_BOUND_START_FIXTURE=1` on isolated PostgreSQL 18 `127.0.0.1:55435/precision_after`, `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker`: PASS exit 0, 2 tests, 1.73s Vitest duration. A forced terminal-event insert failure after a fake handler left the run `running` without a terminal event. The fixture used fake policy, sinks and handlers, not Redis or actual worker bootstrap. The identified PostgreSQL fixture was stopped and its data retained.
- Strict mode is experimental: matching requests are retained without cleanup, legacy rows may be refused, identical stale workers are not fenced, and lost commit responses, Redis and mixed-version rollout remain unresolved. FA-054, FA-097, FA-100, FA-131 and real end-to-end demonstration remain open; readiness NOT READY. Next: settle retention/legacy policy, test actual queue and bootstrap with isolated services, and assess ownership fencing.

## 2026-11-06 — preparatory bound terminal event transaction

- Branch `final-audit`, base `354ab79`. FA-131: the executor records terminal state before appending the terminal event, so a failed append can leave a terminal run without that event. Added an **unwired** `PostgresRunStore.finishBound` operation that verifies request/queue and commits the terminal state with its chained event. It retains the request and does not provide worker ownership or an effect fence. The production and experimental worker paths still use the old finish behavior.
- Windows / Node 24.15.0 / isolated PostgreSQL 18 at `127.0.0.1:55435/precision_after`. After memory build, with `BUILDASAAS_BOUND_START_FIXTURE=1`, `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker`: PASS exit 0, 2 tests, 2.08s Vitest duration. A fixture constraint forced terminal event insertion to fail and the row remained `running`; after removing it, one event and a terminal row were committed. Wrong queue, altered payload and repeated finish were refused. Fixture tables were temporary or uniquely created; the identified database process was stopped and its data retained.
- Memory `run-store.test.ts` and `chain.test.ts`: PASS exit 0, 19 tests. Memory build/typecheck, worker typecheck and targeted lint passed. No real Redis, Docker or model call was used. FA-131 and FA-100 remain OPEN; payload retention, ownership, legacy policy, rollout and full worker integration remain unresolved. Readiness NOT READY. Next: integrate and test all terminal paths under the strict opt-in after resolving the outstanding policies.

## 2026-11-06 — experimental worker identity opt-in

- Branch `final-audit`, base `93bdda1`. Added `WORKER_DELIVERY_IDENTITY=strict` to install the prepared bound-start callback at worker bootstrap, capturing the configured worker queue. `legacy` remains the default and leaves FA-100 open. Invalid mode and an empty strict queue fail before opening services. Strict mode refuses unverifiable legacy or canceled-running deliveries and retains request payloads even after terminal state; retention/cleanup and mixed-version rollout are unresolved. `.env.example` documents these limitations. No existing deployment or database was changed.
- Windows / Node 24.15.0. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/bound-start.test.ts src/main.test.ts src/processor.test.ts --maxWorkers=1 --minWorkers=1`: PASS exit 0, 17 tests, 3.59s Vitest duration. Worker build/typecheck and targeted lint passed; root `node scripts/verify-docs.mjs` exited 0. With `BUILDASAAS_BOUND_START_FIXTURE=1` on isolated PostgreSQL 18 `127.0.0.1:55435/precision_after`, `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1`: PASS exit 0, 2 tests, 1.86s Vitest duration. The fixture used the strict adapter and real processor/store with fake policy, sinks and handler; it did not start real Redis or worker bootstrap. The identified database process was stopped and its data retained.
- This opt-in is not a production security boundary: old workers can bypass it, same-request workers still rely on effect claims, failed or canceled-running deliveries need recovery, and sensitive payloads have no cleanup policy. Actual Redis, complete migrations, worker bootstrap, FA-054 shared spending, FA-097 migration coordination, and live demo remain unverified; readiness NOT READY. Next: settle legacy/retention and rollout policy, establish isolated services, and test the real queue and crash paths before enabling strict mode.

## 2026-11-06 — interrupted bound attempt fixture

- Branch `final-audit`, base `033a7ef`. Extended the gated isolated PostgreSQL fixture with a separate local executor process using the opt-in bound callback and real `PostgresEffectLedger`. After its fake handler announced entry following the claim, the test terminated only that fixture process and retried through the processor. The retry emitted `run.deferred`, did not invoke the fake handler, and left the run `running` with an unapplied effect claim. The fixture retains its generated schema if its own child fails to exit; in this run it exited and the schema was removed.
- Windows / Node 24.15.0 / isolated PostgreSQL 18 at `127.0.0.1:55435/precision_after`: with `BUILDASAAS_BOUND_START_FIXTURE=1`, `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker`: PASS exit 0, 2 tests, 1.80s Vitest duration. Worker typecheck and targeted lint passed. The identified database process was stopped and its data retained.
- This used a minimal effect table without the production epoch trigger, fake policy/events/handler, and no real Redis, BullMQ worker, Docker, model or external side effect. The result is deferral requiring follow-up, not automatic recovery or exactly-once execution. Worker bootstrap still does not enable the bound callback. Legacy/retention policy, FA-100, FA-054, FA-097 and the real end-to-end demo remain open; readiness NOT READY.

## 2026-11-06 — identical bound delivery overlap

- Branch `final-audit`, base `2cf193f`. Extended the opt-in bound-start PostgreSQL fixture to run two real processors/executors with separate connections and `PostgresEffectLedger`. The first fake stage body was held open; the second delivery reported `run.deferred`, did not run the body, and left the run running. After release, the first finished and the single effect row was applied. The fixture uses a minimal `stage_effect` table without the production epoch trigger, fake policy/event sinks/handler, no Redis or actual worker bootstrap. It proves this controlled overlap, not exactly-once side effects or crash recovery.
- Windows / Node 24.15.0 / isolated PostgreSQL 18 at `127.0.0.1:55435/precision_after`: with `BUILDASAAS_BOUND_START_FIXTURE=1`, `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker`: PASS exit 0, 2 tests, 1.77s Vitest duration. The first typecheck failed on an optional test callback; after correction and a bounded fixture wait, worker typecheck and targeted lint passed. The uniquely created fixture schema was removed; the identified database process was stopped and its data retained.
- Worker bootstrap still does not enable the bound callback. Legacy and retention policy, old-worker rollout, actual Redis behavior, crash/side-effect recovery and the live demo remain unresolved. FA-100, FA-054 and FA-097 remain OPEN; readiness NOT READY. Next: resolve the pending policies, integrate the boundary, then test real isolated queue delivery and failure cases.

## 2026-11-06 — opt-in executor bound-start path

- Branch `final-audit`, base `ea575fd`. `RunExecutor` now accepts an optional bound-start callback before its legacy cancellation read or start; refusal cannot trigger the generic run-finish handler, cancellation is not logged twice, and an accepted run is not started twice. The callback must be wired to a trustworthy atomic boundary. **Worker bootstrap does not configure it**, so FA-100 and current production behavior remain unchanged.
- Windows / Node 24.15.0. Runtime build passed; `node ../../node_modules/vitest/vitest.mjs run src/executor.test.ts src/idempotency.test.ts --maxWorkers=1 --minWorkers=1` in `packages/runtime`: PASS exit 0, 85 tests, 2.95s Vitest duration. The first worker typecheck failed because a fixture request's `kind` widened to `string`; after adding its `RunRequest` annotation, worker typecheck and targeted ESLint passed.
- With `BUILDASAAS_BOUND_START_FIXTURE=1` and `DATABASE_URL=postgres://audit_fixture@127.0.0.1:55435/precision_after`, `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker`: PASS exit 0, 2 tests, 2.40s Vitest duration. The fixture uses the real processor, executor and PostgreSQL store with fake policy, event sink and handler; it confirms altered, valid and canceled delivery behavior, not Redis or actual worker bootstrap. The identified isolated PostgreSQL process was stopped and its data retained.
- Next: resolve pending legacy behavior and payload retention, coordinate mixed-version rollout, wire the callback at the actual worker boundary and test isolated Redis, crashes and duplicate effects. FA-100, FA-054, FA-097 and a genuine live demonstration remain open; readiness NOT READY.

## 2026-11-06 — bound cancellation and event atomicity

- Branch `final-audit`, base `2e7d116`. The unwired `startBound` now appends its verified pending `run.canceled` event in the same PostgreSQL transaction as the state transition. A fixture constraint forces the event insert to fail: the test confirms the row stays pending, then removes the constraint and verifies a retry produces one canceled row and one event. A separate-session cancellation race also produces one event. The existing worker still uses the old start path.
- Windows / Node 24.15.0 / isolated PostgreSQL 18 at `127.0.0.1:55435/precision_after`. After memory build, with `BUILDASAAS_BOUND_START_FIXTURE=1`, `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker`: PASS exit 0, 2 tests, 0.932s Vitest duration. The fixture used a temporary table and a uniquely created and removed schema; the identified database process was stopped and retained. Memory `run-store.test.ts` and `chain.test.ts`: 19 passed. Memory/worker typechecks and targeted lint passed. No real Redis, Docker or model was used.
- FA-100 remains OPEN: this primitive is not wired, the old pre-start cancellation path is unchanged, and identical delivery fencing, legacy behavior, payload retention and mixed-version rollout remain unresolved. FA-054 and FA-097 remain open; readiness NOT READY. Next: resolve pending policies, integrate and test the full worker boundary with isolated Redis, then validate the real task path.

## 2026-11-06 — bound pending cancellation

- Branch `final-audit`, base `3e37908`. The unwired `startBound` primitive now returns `started`, `canceled` or `refused`: a matching pending row with cancellation becomes canceled without a start timestamp; a canceled running row is refused and stays running. Payload and queue matching remain mandatory before either transition. The primitive does not append a cancellation event, and the worker still uses the old start path. The legacy-row decision and payload-retention policy remain pending.
- Windows / Node 24.15.0 / isolated PostgreSQL 18. After rebuilding memory, with `BUILDASAAS_BOUND_START_FIXTURE=1` and `DATABASE_URL=postgres://audit_fixture@127.0.0.1:55435/precision_after`, `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker`: PASS exit 0, 2 tests, 0.876s Vitest duration, including the row-lock cancellation race and refusal of a changed request. Memory run-store suite: 15 passed; memory and worker typechecks and targeted lint passed. The identified database fixture was stopped and its data retained. No Redis, Docker or live model was used.
- FA-100 remains OPEN: the primitive is unwired, identical deliveries can overlap, and event logging, lost response, retention, legacy behavior and mixed-version rollout need solutions and tests. FA-054 shared spending and FA-097 migration coordination remain open; readiness NOT READY. Next: resolve pending policies, integrate identity checking before any executor state change, and validate with isolated Redis and a real worker.

## 2026-11-06 — bound-start PostgreSQL concurrency

- Branch `final-audit`, base `8693277`. Extended the gated bound-start test with separate PostgreSQL connections. One transaction changed the stored intent or set cancellation while holding a row lock; an observer confirmed the bound start was blocked before the transaction committed. In both cases the waiting start refused the request and left the row pending. The test used a newly created random fixture schema and removed only that schema. The worker does not use `startBound` yet.
- Windows / Node 24.15.0, isolated PostgreSQL 18 at `127.0.0.1:55435/precision_after`: with `BUILDASAAS_BOUND_START_FIXTURE=1`, `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker`: PASS exit 0, 2 tests, 0.846s Vitest duration. Worker typecheck and targeted lint passed. The fixture process was identified by data directory and port, stopped, and its data retained. No Redis, Docker or real model was used.
- The test does not establish exclusive ownership, identical-delivery safety, lost-response recovery, end-to-end cancellation, or an old-worker migration fence. Legacy and canceled-row handling, retention and rollout remain undecided; FA-100 remains OPEN. Next: resolve those choices, integrate the boundary before any worker status changes, and test against isolated Redis and the real worker. Readiness NOT READY.

## 2026-11-06 — strict run-start primitive, not wired

- Branch `final-audit`, base `5483945`. Added `PostgresRunStore.startBound`, a single guarded update comparing the retained JSONB request and queue while refusing canceled, terminal, missing, mismatched and unverifiable rows. It retains the request through a matching retry. A false result is deliberately ambiguous and does not change the row. This is a preparatory primitive only: the worker still calls the old `start`, so FA-100 is NOT FIXED. It is not a worker lease; identical concurrent deliveries may both start. Legacy handling, canceled-run outcome, retention/cleanup and rollout must be decided before wiring it.
- Windows / Node 24.15.0. After building `@buildasaas/memory`, with `BUILDASAAS_BOUND_START_FIXTURE=1` and `DATABASE_URL=postgres://audit_fixture@127.0.0.1:55435/precision_after`, in `apps/worker` `node ../../node_modules/vitest/vitest.mjs run src/bound-start.integration.test.ts --maxWorkers=1 --minWorkers=1`: PASS exit 0, 1 test, 1.15s Vitest duration. It used a connection-local temporary table and checked JSONB reordering, changed request, queue, retry, terminal, legacy, cancellation and missing rows. It did not exercise concurrent sessions, full migrations, Redis or a worker. The identified fixture process was stopped and data retained.
- With the gate unset, that fixture reported 1 SKIP, not a pass. `packages/memory` `node ../../node_modules/vitest/vitest.mjs run src/run-store.test.ts --maxWorkers=1 --minWorkers=1`: PASS exit 0, 15 tests. Memory build/typecheck, worker typecheck and targeted lint passed. The first lint attempt failed because it ran concurrently with the memory declaration build; the repeat after the build passed. No live model was used.
- Next: decide legacy and cancellation handling, add concurrent and restart coverage and integrate this boundary atomically before any cancellation/status write. Coordinate migration and mixed-version rollout (FA-097), establish isolated Redis/Docker, then validate the real task path. FA-054 and the live demonstration remain open; readiness NOT READY.

## 2026-11-06 — bounded sandbox client shutdown

- Branch `final-audit`, base `f55eba9`. FA-130: after a timeout/abort, successful container removal could leave the runner waiting forever for a Docker client that never emits `close` or `error`; a synchronous client-kill exception could also skip removal. The runner now bounds the client-exit wait to 15 seconds, reports unknown container state if it expires, and attempts removal after a throwing kill. No pre-fix or real-Docker reproduction was run.
- `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/sandbox --concurrency=2 --force`: PASS exit 0, 3.551s, 3 tasks / zero cached; 51 passed / 5 Docker cases skipped. Windows / Node 24.15.0. Targeted lint on the sandbox runner and timeout tests: PASS exit 0. Regression tests used fake processes, not actual Docker.
- This does not prove process or container termination, avoid the Docker create/remove race, or bound a stalled event loop. FA-100 durable queue identity, FA-054 shared budgets, FA-097 migration coordination and current live end-to-end execution remain open; readiness NOT READY. Next: resolve the pending legacy-run policy, safely establish isolated services, and exercise the real task path.

## 2026-11-06 — sandbox cleanup failure propagation

- Branch `final-audit`, base `2e3d937`. Changes in `packages/sandbox/src/runner.ts` and `runner-timeout.test.ts` surface cleanup failure even if the Docker client never closes, including a cleanup-client kill that throws. The reported failure means cleanup is unconfirmed; it does not prove the container stopped. No actual Docker daemon was used.
- Before the last small error-normalization edit, `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/sandbox --concurrency=2 --force` exited 0 in 3.173s: 49 passed / 5 Docker tests skipped. Targeted ESLint then exited 1 on `prefer-promise-reject-errors`; the code was adjusted to wrap non-Error rejections.
- Initial attempts to rerun were not executed because automatic approval review hit a usage limit. After access returned, in `packages/sandbox`, `node ../../node_modules/vitest/vitest.mjs run src/runner-timeout.test.ts src/runner-abort.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 8 passed, 1.78s Vitest duration. `corepack pnpm --filter @buildasaas/sandbox typecheck` and targeted ESLint on the changed sandbox files each exited 0. These use fake processes, not Docker.
- FA-100 durable queue identity, FA-054 shared budgets, FA-097 migration coordination, isolated services, and the real-model demonstration remain open; readiness is NOT READY.

## 2026-11-06 — sandbox cleanup error ordering

- Branch `final-audit`, base `a473853`. FA-128: a Docker client `error` event after abort/timeout could reject before already-started container removal finished, concealing its failure. The runner now waits for that cleanup and propagates cleanup failure. A fake-process test checks the delayed settlement and failure path. No pre-fix or real-Docker reproduction was run.
- `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/sandbox --concurrency=2 --force`: PASS exit 0, 3.223s, 3 tasks / zero cached; 47 passed / 5 skipped. Windows / Node 24.15.0, Docker integration gate unset. Targeted ESLint on `runner.ts` and `runner-abort.test.ts`: PASS exit 0. No actual container was launched.
- A failed or timed-out cleanup still leaves container state unknown, and creation/removal race handling is not proven. FA-100 queue identity, FA-054 shared budgets, FA-097 migration coordination and live end-to-end execution remain open. Readiness remains NOT READY. Next: resolve the pending legacy-run decision, establish authorized isolated services, and test the real queue/task path.

## 2026-11-06 — queue-identity implementation boundary

- Branch `final-audit`, base `b65aaff`. Rechecked `PostgresRunStore`, the worker processor and executor start/cancellation ordering against FA-100. Recorded a concrete proposed atomic binding boundary, rollout constraints, legacy alternatives and service-backed test requirements in DECISIONS. This is a proposal, not an implemented fix or a decision on unverifiable historical rows.
- `docker info --format '{{.ServerVersion}}'`: BLOCKED, exit 1; Docker Desktop's Linux engine pipe was absent. This was a read-only check and did not start Docker. No application code or service state was changed. The most recent full offline test evidence is the preceding 1,887 passed / 225 skipped checkpoint; it was not rerun for this documentation-only update.
- FA-100, FA-054, FA-097, isolated Redis/Docker and a current real-model end-to-end run remain open. Next: obtain the pending legacy-row policy, implement and test the atomic boundary, and establish isolated service-backed verification. Readiness remains NOT READY.

## 2026-11-06 — semantic threshold validation

- Branch `final-audit`, base `b22a254`. FA-127: built-in semantic cache accepted non-finite or non-positive similarity thresholds; with `NaN`, the threshold comparison could accept a best candidate without a meaningful similarity bound. It now refuses values outside `(0, 1]`. Tests cover invalid values and the upper boundary. This intentionally changes behavior for users who set zero or negative thresholds; no pre-fix or real-provider test was run.
- `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/model-gateway --concurrency=2 --force`: PASS exit 0, 6.865s, 4 tasks / zero cached; 207 tests passed. Windows / Node 24.15.0; targeted semantic-cache ESLint exited 0. No live model or integration service was used.
- A positive threshold is not proof of semantic equivalence, and custom caches must validate their own settings. FA-054, FA-097, FA-100 and the real end-to-end demo remain open; readiness NOT READY. Next: resolve the pending legacy-run decision, establish authorized isolated services, and validate the real queue/task path.

## 2026-11-06 — full offline test rerun

- Branch `final-audit`, commit `4a4799c`, Windows / Node 24.15.0 / pnpm 12.6.0; service and live-model gates unset. `corepack pnpm exec turbo run test --concurrency=2 --force`: PASS exit 0, 3m37.287s, 49 tasks successful / zero cached. The 27 package test summaries in their `.turbo/turbo-test.log` files total 1,887 passed and 225 skipped; the logs are generated and may be overwritten by future runs. The benchmark reported 348 passed / 8 skipped, and its self-test took 163.7s. This supersedes the previous offline command failure, not the missing service-backed verification.
- Redis and PostgreSQL integrations, Docker sandbox/deployment cases, and acceptance-image integration were among the skips. No real model or paid API call was made. The separate `pnpm verify` gate was NOT RUN because its isolated services are unavailable. FA-054 shared spending, FA-097 migration coordination, FA-100 durable queue identity and a genuine live end-to-end task remain open. Readiness remains NOT READY.
- Next: resolve the pending legacy-row decision for FA-100; establish authorized isolated Redis/Docker without affecting unrelated workloads; then run the bounded, real-model engineering demonstration and applicable failure cases.

## 2026-11-06 — semantic reasoning-effort identity

- Branch `final-audit`, base `726e6b3`. FA-126: the built-in semantic cache omitted reasoning effort from its namespace even though the exact cache used it. Added comparison of low, high and omitted effort with a direct in-memory regression. No pre-fix or real-model test was performed.
- `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/model-gateway --concurrency=2 --force`: PASS exit 0, 8.977s, 4 tasks / zero cached, 201 tests passed; Windows / Node 24.15.0. Targeted lint for both semantic-cache files: PASS exit 0. No paid model call or service integration occurred.
- External cache implementations remain responsible for their own namespaces. The full offline test command previously failed before the benchmark fix and has not been rerun; FA-054, FA-097, FA-100 and the genuine live demo remain open. Readiness is NOT READY. Next: resolve the pending legacy-run policy and isolated infrastructure permissions, then validate the real queue and task path.

## 2026-11-06 — full offline test checkpoint and benchmark integration repair

- Branch `final-audit`, base `ae79391`, Windows / Node 24.15.0 / pnpm 12.6.0; integration and live-model environment gates unset. `corepack pnpm exec turbo run test --concurrency=2 --force`: FAIL exit 1 after 3m33.726s, 48 successful / 49 attempted tasks, zero cached. Benchmark: 335 passed / 11 failed / 8 skipped. The previously recorded repository-wide build/typecheck remains separate. Other suites also had service-gated skips; they are not passes. The benchmark self-test alone consumed about 160s; no live model was called.
- FA-125: C configured an empty acceptance adapter after runtime started treating empty cases as skipped, so it exhausted revisions before reaching review. Replaced that wiring with a real rerun of configured visible checks, explicitly labeled as a visible recheck; the hidden scoring suite remains separate and skipped until the scorer executes it. The recheck calls the authorization callback, forwards the signal, and an empty list remains empty. This adds check execution time to C and is not independent acceptance.
- In `benchmark`, `node ../node_modules/vitest/vitest.mjs run src/capstone.test.ts src/large-repo.test.ts src/live-executor.test.ts src/verify-live.test.ts --maxWorkers=1 --minWorkers=1`: PASS exit 0, 100 tests, Vitest duration 7.58s, with fake providers/runners. `corepack pnpm --filter @buildasaas/benchmark typecheck` and targeted ESLint on both changed benchmark files: PASS exit 0. No full-suite rerun after this fix. No real model, Docker, Redis, or PostgreSQL was used in this checkpoint.
- Redis and Valkey executables were not found on PATH or in the workspace; WSL listed only Docker Desktop after a read-only elevated check. Docker was not started. Readiness remains NOT READY; durable queue identity FA-100, shared spending FA-054, migration coordination FA-097, and current-code live demonstration remain open. Next: resolve the pending legacy-row decision, establish authorized isolated services, and run the real task path.

## 2026-11-06 — repository-wide offline compilation checkpoint

- Branch `final-audit`, commit `de73c62`, Windows / Node 24.15.0 / pnpm 12.6.0. `corepack pnpm exec turbo run build typecheck --concurrency=2 --force`: PASS exit 0, 49.742s, 54 tasks / zero cached across 27 packages. Vite emitted two warnings about annotations in dependency `zod`; the UI build completed. `corepack pnpm lint`: PASS exit 0. No integration service or model call was involved.
- The `pnpm verify` script was inspected but NOT RUN at this checkpoint: it explicitly enables PostgreSQL, Redis, Docker sandbox, deployment and acceptance gates and requires disposable targets. The currently unavailable Docker environment was not started. Build and lint do not establish runtime integration or a successful demo. FA-054, FA-097, FA-100, and genuine live end-to-end verification remain open; readiness remains NOT READY.
- Next: resolve the pending decision on legacy rows for durable queue-payload binding, establish authorized isolated service infrastructure, and validate a bounded live engineering task. Preserve all existing untracked audit artifacts.

## 2026-11-06 — semantic embedding-space identity

- Branch `final-audit`, base `e637c32`. FA-124: semantic cache namespace omitted the provider/model that generated the embedding, so a fallback and recovered primary could compare incompatible vectors. Gateway now carries that identity to the built-in semantic cache. Fake-provider tests cover fallback, recovery and a same-space cache hit. No pre-fix or live-provider test was run.
- `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/model-gateway --concurrency=2 --force`: PASS exit 0, 6.378s, 4 tasks / zero cached, 200 tests passed. Windows / Node 24.15.0. Targeted ESLint on gateway and semantic-cache files: PASS exit 0. No live model call was made.
- External semantic-cache implementations must honor the optional embedding-space argument; different endpoints/accounts/revisions under the same provider and model remain indistinguishable. FA-054, FA-100, FA-097 and the live end-to-end demo remain open; readiness NOT READY. Next: resolve the pending legacy-run policy, safely establish isolated Redis/Docker, and validate a bounded real task.

## 2026-11-06 — embedding provider cache identity

- Branch `final-audit`, base `7135fa9`. FA-123: embedding cache lookup previously used the model name and text without the provider identity; same-named primary and fallback providers could reuse each other's vectors. Qualified the gateway's cache namespace with a structured provider/model key. Existing callers that prepopulate the cache must use `embeddingProviderModelKey`; unqualified entries become misses. No pre-fix test or real provider call was run.
- `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/model-gateway --concurrency=2 --force`: PASS exit 0, 6.499s, 4 tasks / zero cached; 198 tests passed. Windows / Node 24.15.0; fake provider regression checks fallback then recovery. Targeted ESLint on `packages/model-gateway/src/embedding-cache.ts`, `embedding-cache.test.ts`, and `gateway.ts`: PASS exit 0. No live model or paid call was made.
- This isolates provider IDs, not endpoint, account, model version or tenant when a cache is shared. FA-054 shared/restart-safe budgets, FA-100 durable queue identity, FA-097 migration coordination, and a live demonstration remain open; readiness NOT READY. Next: resolve the pending legacy-row decision, establish authorized isolated Redis/Docker, then validate a bounded real task.

## 2026-11-06 — pre-start failure handling

- Branch `final-audit`, base `f296d5a`. FA-122: the executor's generic catch could call `finish(..., unresolved)` after a failed cancellation lookup or rejected start, despite never confirming a start. It now does so only after `runs.start` returns successfully. Fake-store regressions cover both pre-start failures and the existing post-start unresolved behavior remains tested. No pre-fix test, real queue or database reproduction was run.
- `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/runtime --concurrency=2 --force`: PASS exit 0, 15.899s, 13 tasks / zero cached; runtime 307 passed / 3 skipped. Windows / Node 24.15.0; sandbox integration gate unset. `corepack pnpm exec eslint packages/runtime/src/executor.ts packages/runtime/src/executor.test.ts`: PASS exit 0. No real model or service was used.
- A start whose database commit succeeds but response is lost may still leave a running record for reconciliation. Successful start is not a distributed lease or queue identity check. FA-100, FA-054, FA-097 and live demonstration remain open; readiness NOT READY. Next: resolve the pending legacy-row policy for durable payload binding, establish authorized isolated Redis/Docker, then run the bounded real task.

## 2026-11-06 — concurrent agent-session guard

- Branch `final-audit`, base `69a508a`. FA-121: the worker's cached agent path shares mutable stage signal and authorization/session context, making concurrent same-run stages unsafe. Added a process-local in-flight guard that stays held until the handler and decline logging settle, including after cache eviction. A fake-model regression holds one plan in flight, refuses another, and checks the first observes its own cancellation. No pre-fix or real multi-worker reproduction was run.
- `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/worker --concurrency=2 --force`: PASS exit 0, 55.47s, 17 tasks / zero cached; worker 256 passed / 78 skipped. Windows, Node 24.15.0, no isolated integration gates enabled. `corepack pnpm exec eslint apps/worker/src/agent-path.ts apps/worker/src/agent-path.test.ts`: PASS exit 0. No model call, Redis or Docker integration was performed.
- The guard is local to this adapter and does not fence other processes or uncooperative external effects; a hung handler can keep it held indefinitely. FA-100 queue intent binding, FA-054 shared route budgets, FA-097 migration coordination, and the live demonstration remain open. Readiness remains NOT READY. Next: resolve the pending legacy-row policy decision for FA-100, safely establish isolated Docker/Redis, then validate the genuine bounded task path.

## 2026-11-06 — stage identity and session integrity batch

- Branch `final-audit`, base `d61aea1`. FA-119: a pre-fix in-memory run with two identical stage keys and different parameters reported success while calling only the first handler. Added validation before API/internal persistence, pending dispatch and executor state changes. Invalid stored pending intents remain pending and need operator investigation. FA-100 (binding queue payloads to stored intent) remains open.
- FA-120: the worker cached the first task spec and ignored later changes, and eviction could discard an active path. Added exact spec consistency, executor propagation of previous successful stages, and a fail-closed session-availability check. A late return after abort cannot mark the session completed. Lost sessions are not reconstructed, and outside callers must provide the previous-stage information.
- The first combined check failed: `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/runtime --filter=@buildasaas/contracts --filter=@buildasaas/api --filter=@buildasaas/orchestrator --filter=@buildasaas/worker --concurrency=2 --force` exited 1 in 17.8s; three context-selection tests provided zero fake acceptance cases, which the application correctly marks skipped. Changed those test fixtures to supply an explicit passing fake case, not real acceptance evidence.
- Repeated that exact combined command on Windows / Node 24.15.0 / pnpm 12.6.0: PASS exit 0, 54.9s, 30 tasks, zero cached. Contracts 15 passed; runtime 305 passed / 3 skipped; orchestrator 43 passed / 2 skipped; API 63 passed / 7 skipped; worker 255 passed / 78 skipped. The new 256-run eviction regression passed with fake models. These skips include service-backed cases, and no real provider or full application workflow was exercised.
- Targeted ESLint on all changed TypeScript files: PASS exit 0 after an initial sandbox EPERM accessing the Corepack cache; `git diff --check`: PASS after normalizing an accidentally changed file's line endings. The combined run skipped the PostgreSQL case. Separately, on the dedicated stopped-then-started `127.0.0.1:55435/precision_after` fixture, with `BUILDASAAS_DUPLICATE_STAGE_FIXTURE=1`, `node ../../node_modules/vitest/vitest.mjs run src/duplicate-stage.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 0: 1 passed, 1.11s Vitest duration. It uses a connection-local temporary table and fake worker dependencies, not Redis or a full migration. The process was identified by data directory and port, stopped, and fixture data retained. Docker remains unavailable; do not start it without the pending permission. No Command Code sessions or model calls were started for this batch.
- Next: (1) resolve FA-100's handling of legacy/running rows with the pending user decision and implement durable payload binding; (2) obtain permission for safe isolated Docker startup and verify PostgreSQL/Redis/worker/sandbox integration; (3) validate a bounded real-model engineering task and record costs and evidence. Shared route budgets FA-054 and migration coordination FA-097 remain open. Current readiness remains NOT READY.

## 2026-10-30 — baseline in progress

- Worktree: `BUILDASAAS-final-audit`, branch `final-audit`, base `e7fa6badf5c5bd4fc0833d9b851054fb37709cff`; fetched `origin/main` and `origin/final-audit` were identical at setup.
- The separate `BUILDASAAS` checkout contains extensive uncommitted work on `adaptive-orchestration`; it was not copied or modified. Its `context.md` and `PROGRESS.md` are historical context, not evidence about this branch.
- Windows, Node 24.15.0, pnpm 12.6.0. `corepack pnpm install --frozen-lockfile`: PASS, exit 0, 7.5s, no packages downloaded; install ran `msgpackr-extract`'s allowed install hook. Initial sandbox attempt failed with EPERM accessing Corepack cache; successful retry used approved elevated execution.
- `corepack pnpm verify`: INCONCLUSIVE, interrupted during tests after prolonged silence, exit 1. Run against the base commit before the README edit with no service configuration intentionally supplied; build passed (27 tasks, 10 cached), typecheck passed (49 tasks, 32 cached), lint completed, and tests started. Some gated tests were skipped, and Turbo replayed cached tests from the shared worktree cache. No overall test or verification pass is claimed. Run again with isolated cache and bounded concurrency and preserve a full log.
- `docker info --format '{{.ServerVersion}}'`: BLOCKED, exit 1; Docker engine pipe unavailable, and Docker config access denied in sandbox. No database, Redis, sandbox, live model or end-to-end demonstration verified.
- Inspected package/workspace/Turbo configuration, Compose, environment template, README, verification instructions, API dispatch, producer, worker processor, run store, reconciliation and benchmark summary. Details and risks in adjacent records.
- The requested model key was not read, logged or used. Provider/model identity and free-tier eligibility remain unverified; no live calls were made.
- Corrected README's Node and package-manager requirements against `package.json`. `node scripts/verify-docs.mjs`: PASS, exit 0, 0.53s, Windows / Node 24.15.0 at base commit plus the README edit. The docs gate does not establish end-to-end startup.
- FA-001 was reproduced using the built reconciliation function and a simulated old running record: it writes `unresolved` without any liveness input (Node script exit 0). This is not a live queue or database test. No repair was attempted without a safe concurrency design.
- Initial audit and README correction committed locally as `ee6043f`. No push or merge.

Next: (1) capture verification completion and skipped suites; (2) reproduce and fix reconciliation's age-only terminalization with a design that respects queue liveness and races; (3) establish isolated Docker/Postgres/Redis and validate the real task path. Do not run held-out evaluation for tuning.

## 2026-10-30 — terminal redelivery fix

- At `9bdc1c4`, reproduced FA-006 with `corepack pnpm exec vitest run src/idempotency.test.ts -t 'does not execute a new stage on redelivery after the run is terminal' --maxWorkers=1 --minWorkers=1` in `packages/runtime`: exit 1, one failed and four filtered out; the supposedly terminal run executed the handler and returned success.
- Guarded Postgres start now rejects zero-row updates; the in-memory store rejects terminal starts. Added the regression and a fake-pool row-count test; added an isolated-Postgres integration assertion and updated worker integration fixtures to create the mandatory run record. Existing tests that expected work to restart after a terminal verdict were corrected to verify the ledger independently and require terminal rejection.
- Windows / Node 24.15.0 / pnpm 12.6.0, no DB/Redis variables intentionally supplied: `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/runtime --filter=@buildasaas/worker --concurrency=2` exit 0, 24.3s, 19 tasks, 11 cached; runtime 163 passed / 3 skipped, worker 121 passed / 16 skipped. `corepack pnpm exec turbo run typecheck test --filter=@buildasaas/memory --concurrency=2` exit 0, 4.9s, 8 tasks, 6 cached; memory 72 passed / 38 skipped. These are offline results, not database or queue validation. Targeted ESLint on touched TypeScript files exit 0. Integration fixture edits after the worker run require the next service-backed checkpoint.
- FA-001 remains open: the current fix stops work that starts after a premature terminal verdict, but cannot stop an attempt already executing when reconciliation terminalizes it. Concurrent running attempts and duplicate effects remain a separate risk. Docker remains unverified in this pass.
- Next: (1) design and test a concurrency-safe reconciliation/worker ownership boundary; (2) validate producer paths and terminal redelivery with isolated Postgres/Redis; (3) run a bounded uncached repository verification and establish the real model/sandbox demo.

## 2026-10-30 — duplicate run-ID reservation

- At base `3a6cce8`, `corepack pnpm exec vitest run src/dispatch.test.ts --maxWorkers=1 --minWorkers=1` in `apps/orchestrator` exited 1: the simulated duplicate was enqueued. Changed public dispatch to atomically reserve the ID in Postgres and reject a conflict before enqueueing; the API translates that conflict to 409. Internal idempotent `request` remains for existing worker flows.
- Windows / Node 24.15.0 / pnpm 12.6.0, no DB or Redis variables intentionally supplied: `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/api --filter=@buildasaas/orchestrator --filter=@buildasaas/memory --concurrency=2` exited 0 in 26.9s, 23 tasks / 12 cached; API 23 passed, orchestrator 39 passed, memory 73 passed / 39 skipped. Concurrent API and producer tests use fakes; a new real-Postgres concurrency test was skipped. Targeted `corepack pnpm exec eslint` on the eight changed TypeScript files exited 0 in 9.9s.
- The write-then-enqueue gap remains: a failure after reservation leaves a pending ID that cannot be resubmitted through this API. FA-001 also remains open. No live service, model or benchmark was run in this pass.
- Next: (1) address queue/worker liveness and reconciliation safely; (2) validate run reservation, redelivery and crash cases with isolated Postgres/Redis; (3) finish the uncached baseline and establish the real sandbox/model demo.

## 2026-10-30 — authoritative status lookup

- At `a305eb0`, `corepack pnpm exec vitest run src/status.test.ts --maxWorkers=1 --minWorkers=1` in `packages/workflow` exited 1: both a failed resolver and an absent run returned `succeeded` from simulated BullMQ completion. Added fail-closed handling and sanitized resolver errors; updated the Redis integration expectation for a missing record.
- Windows / Node 24.15.0 / pnpm 12.6.0, no Redis variable intentionally supplied: `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/workflow --concurrency=2` exited 0 in 3.57s, four tasks / one cached; 15 passed / 6 skipped. `corepack pnpm exec eslint packages/workflow/src/index.ts packages/workflow/src/status.test.ts packages/workflow/src/redis.integration.test.ts` exited 0 in 3.2s. Tests use a fake queue; Redis integration was skipped.
- The resolver-free mode still reports delivery state only. FA-001 and the write-then-enqueue recovery gap remain open. The real demo and full repository gate have not been run. Next: reconciliation liveness design, isolated service-backed tests, then a genuine model/sandbox demo.

## 2026-10-30 — isolated service verification and concurrent verdict

- Started Docker Desktop and two disposable `--rm` containers, `buildasaas-final-audit-pg` at 127.0.0.1:55432 and `buildasaas-final-audit-redis` at 127.0.0.1:56379, using locally cached `pgvector/pgvector:pg16` and `redis:7`. The separate pre-existing project containers and volumes were not used. PostgreSQL data in this isolated container is ephemeral.
- With `DATABASE_URL=postgres://audit:audit-only@127.0.0.1:55432/audit`, `corepack pnpm exec vitest run src/reconcile.integration.test.ts --maxWorkers=1 --minWorkers=1` in `packages/memory`: PASS exit 0, 5 tests, 3.3s, including actual concurrent run-ID reservation and terminal/missing start. With `REDIS_URL=redis://127.0.0.1:56379` and `REDIS_INTEGRATION=1`, `corepack pnpm exec vitest run src/redis.integration.test.ts --maxWorkers=1 --minWorkers=1` in `packages/workflow`: PASS exit 0, 4 tests, 1.55s. An earlier invocation without the opt-in flag skipped all four and is not a pass.
- The existing worker concurrency test exposed an unasserted contradiction: the database retained `unresolved` even when the active owner returned success. Added a deterministic assertion; before the fix, `corepack pnpm exec vitest run src/concurrency.integration.test.ts -t 'refuses a second claim' --maxWorkers=1 --minWorkers=1` with both isolated service URLs exited 1 (one failed, two filtered out). A contended attempt now emits `run.deferred` and does not record a terminal verdict; an audit-write failure after seeing the contended claim also does not close it.
- After the fix, `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/runtime --filter=@buildasaas/worker --concurrency=2`: PASS exit 0, 17.5s, 19 tasks / 11 cached; runtime 164 passed / 3 skipped, worker 121 passed / 16 skipped. With both isolated service URLs, `corepack pnpm exec vitest run src/boot.integration.test.ts src/effect-integrity.integration.test.ts src/concurrency.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker`: PASS exit 0, 8 tests, 4.7s. Targeted ESLint for four changed TypeScript files: PASS exit 0.
- This targeted fix does not establish worker ownership or correct recovery from a dead owner. The age-only reconciler remains open and can still terminalize live work; no end-to-end model run has occurred. Next: address reconciliation safely, verify broader service-backed scenarios, and build the real demonstration. The two disposable audit containers were stopped and automatically removed after testing. Docker Desktop remains running; an unrelated existing egress proxy was already running and was not stopped.

## 2026-10-30 — first real model-backed vertical slice

- At `1d11f5e`, queried Command Code's authenticated model catalog without printing the key; it advertised `reflection/beam:free` and `stealth/glyph-cluster:free`. Provider documentation lists Beam free while capacity lasts and DeepSeek V4.1 Flash as priced. `corepack pnpm exec vitest run src/live.test.ts --maxWorkers=1 --minWorkers=1` in `packages/model-gateway` with `LIVE_MODEL=1`, Command Code base URL and Beam exited 0, 1 test / 5.1s. The test's internal pricing entries are hardcoded, so its cost assertion is not actual billing evidence.
- Started fresh ephemeral PostgreSQL/Redis audit containers on 55432/56379. `corepack pnpm exec turbo run build --filter=@buildasaas/api --filter=@buildasaas/worker --concurrency=2` exited 0, 20 tasks / 13 cached, 9.1s. With the isolated URLs, `API_PORT=18787`, and a temporary local token, `node scripts/serve.mjs --smoke` exited 0 after a simulated read-only handler succeeded and recorded three events. This was not a model or sandbox demonstration.
- Live run `audit-free-demo-01`: Beam planner completed, but the code stage failed because the coder and reviewer were the same declared family; persisted `failed` and the real events are retained. Live run `audit-two-model-demo-02`: configured DeepSeek V4.1 Flash for coder/planner and Beam for review, $0.05 per-route cap, 2,048 output token limit, one revision; persisted `succeeded`, four effects applied and three real model usage events. It wrote `src/add.mjs`; two built-in checks passed but both used the same workspace test. A separate seven-case test, mounted from outside the workspace into a read-only network-disabled Docker container, exited 0. The workspace test matched the original fixture hash. One run is not reliability evidence; model independence is configuration-based and billing is provider-dependent. Estimated DeepSeek gateway cost was $0.0014097 at configured peak rates; no provider invoice was checked.
- Raw run/event snapshots, generated file and test fixtures are under `docs/final-audit/evidence/demo-2026-10-30/`; no supplied key or local token was detected in those evidence files. The reproducibility outline and limitations are in `04-DEMO-RUNBOOK.md`; clean-clone reproduction remains NOT RUN. A diagnostic SQL query initially exited 1 due to a mistaken column name; a corrected query confirmed all four effects applied.
- Stopped the demonstration API/worker and the two disposable audit containers after saving the evidence; no listener remained on port 18787. `node scripts/verify-docs.mjs` initially failed on five path/script false positives in the new audit prose; after correcting that prose it exited 0. Docker Desktop remains running because unrelated pre-existing containers are present.
- Next: finish safe reconciliation/liveness handling (FA-001), execute bounded failure injection and clean-environment setup, and complete the benchmark and viva deliverables. The full audit is not complete.

## 2026-10-30 — sandbox timeout cleanup

- At `80ea14f`, `SANDBOX_DOCKER=1 corepack pnpm exec vitest run src/docker.integration.test.ts -t 'terminates a timed-out command' --maxWorkers=1 --minWorkers=1` in `packages/sandbox` exited 1: Docker inspect still found the timed-out container immediately after the runner returned. The workload was a disposable `alpine:3` container running `sleep 30`.
- The runner now waits for `docker rm -f`, reports a cleanup failure instead of returning a misleading timeout result, and bounds the cleanup wait at 15 seconds. The targeted Docker regression passed after the fix, exit 0, one passed / five filtered out, 5.4s.
- Windows / Node 24.15.0 / pnpm 12.6.0: `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/sandbox --concurrency=2` exited 0, three tasks / zero cached, 3.35s; 34 tests passed / five Docker-gated skipped. With `SANDBOX_DOCKER=1`, `corepack pnpm exec vitest run src/docker.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, five Docker checks passed / one disabled-gate marker skipped, 12.24s. Targeted ESLint exited 0 in 4.9s. The Docker suite pulls `alpine:3`, uses temporary workspaces and checks mount containment, no-network behavior, timeout removal, restoration and out-of-root refusal.
- A daemon failure leaves cleanup outcome uncertain and the startup/remove race remains unproven. FA-001 remains open; the live demo remains one run rather than a reliability assessment. Next: reconciliation liveness and broader failure injection, then clean-clone reproduction and evaluation.

## 2026-10-30 — conflicting terminal verdict and benchmark evidence

- At `0ed3653`, a targeted runtime test `corepack pnpm exec vitest run src/executor.test.ts -t 'does not report success when another actor already finalized the run' --maxWorkers=1 --minWorkers=1` exited 1: the executor returned success after the run was finalized `unresolved`. The Postgres and in-memory stores now reject a guarded finish that did not update a row. This prevents a contradictory `run.finished` event but does not repair age-only reconciliation or stop already-running effects.
- Windows / Node 24.15.0 / pnpm 12.6.0: `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/runtime --filter=@buildasaas/worker --filter=@buildasaas/memory --concurrency=2` exited 0, 21 tasks / 10 cached, 28.7s; runtime 165 passed / 3 skipped, worker 121 passed / 16 skipped, memory 74 passed / 39 skipped. Targeted ESLint exited 0. With a disposable PostgreSQL at 127.0.0.1:55432, `corepack pnpm exec vitest run src/reconcile.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 5 tests / 3.1s. With disposable PostgreSQL and Redis at 127.0.0.1:56379, the worker `src/concurrency.integration.test.ts` suite exited 0, 4 tests / 4.2s, including the conflicting-verdict case.
- Historical A/C summary aggregates in the original checkout match the documented success and cost totals; they predate this branch. Hashes, caveats and the unchanged split are in `05-EVALUATION.md`. `node benchmark/dist/cli.js check` exited 0; its simulated `confirmed: true` authorization line is not owner approval. Added `07-KNOWN-LIMITATIONS.md` with explicit test statuses.
- An uncached `corepack pnpm exec turbo run build typecheck test --concurrency=2 --force` started at commit `0ed3653` and exited 0: 81/81 tasks, zero cached, 12m18s. Across 27 package summaries, 1,297 tests passed and 87 were skipped. Benchmark self-tests accounted for approximately 10m45s and used local fixtures rather than live model evaluation. Full output is in the separate local `BUILDASAAS-audit-evidence/offline-check.log`. Runtime source was modified after the original runtime test completed, so this is evidence for the earlier tested state, not a final current-tree pass.
- The disposable PostgreSQL and Redis audit containers were stopped after these targeted tests; no unrelated container or volume was removed.
- Repository-wide `corepack pnpm lint` initially exited 1 because four preserved demo `.mjs` evidence files were picked up as project source outside the TypeScript project service. Their contents were preserved under `.mjs.txt` names and the runbook was updated; the same lint command then exited 0. `node scripts/verify-docs.mjs` also exited 0. This fixes the audit's evidence layout rather than excluding source files from lint.
- Next: correct FA-001 without assuming age proves death; run the full gate against the final tree and perform clean-clone reproduction; complete security and evaluation review.

## 2026-10-31 — workspace snapshot overlap

- At `369c6ad`, `corepack pnpm exec vitest run src/workspace.test.ts -t 'overlapping' --maxWorkers=1 --minWorkers=1` in `packages/sandbox` exited 1: two tests found their disposable source files deleted after snapshot/restore were called with overlapping source and destination. The initial exception matcher also matched fixture path text; the missing-file assertions exposed the deletion, and the matcher was subsequently made specific.
- Both operations now reject overlapping real paths before deleting, including a directory-link alias and an absent nested destination. Sibling directories with a common textual prefix remain allowed. The guard is not atomic against concurrent filesystem replacement and does not resolve that broader race.
- Windows / Node 24.15.0 / pnpm 12.6.0: the first combined sandbox build/typecheck/test attempt exited 1 because a Vitest worker exited unexpectedly after four test files; this is a failed run, not a pass. A diagnostic rerun `corepack pnpm exec vitest run --maxWorkers=1 --minWorkers=1` in `packages/sandbox` exited 0, 39 passed / five Docker-gated skipped, 3.97s. `corepack pnpm exec turbo run build typecheck --filter=@buildasaas/sandbox --concurrency=2` exited 0, two uncached tasks, 2.7s. With `SANDBOX_DOCKER=1`, the Docker integration file exited 0, five passed / one disabled-gate marker skipped, 17.5s. Targeted ESLint exited 0. The additional test cases were added after that Docker run; they did not alter production code.
- Next: FA-001 still needs a liveness-safe recovery approach; assess workspace path races and other security boundaries, then run final-tree verification and clean-clone reproduction.

## 2026-10-31 — stale-run safety mitigation

- At `201618b`, `corepack pnpm exec vitest run src/reconcile.test.ts --maxWorkers=1 --minWorkers=1` in `packages/memory` exited 1: the fake store showed the old sweep terminalizing both an old pending run and an old running run without liveness evidence. The sweep now reports suspects without changing run state. The worker writes `run.reconciliation_suspected` events into each run's timeline with a transactional status/age recheck and a one-hour per-run notice throttle. The row lock serializes concurrent sweepers; event append and the check share a transaction. A failed append rolls back.
- This is a safety mitigation, not a complete recovery mechanism. An abandoned run can remain pending or running indefinitely; an operator must investigate and there is not yet a supported operator recovery workflow or a lease/fencing protocol. The lower-level explicit `resolve` operation remains available to trusted code but must not be called without establishing that work has stopped. A queue status lookup alone does not prove an old worker is fenced. Notice logging can still generate one event per stale run per hour and the stale-run scan is not yet bounded for large backlogs.
- Windows / Node 24.15.0 / pnpm 12.6.0: `corepack pnpm exec turbo run build typecheck test --filter=@buildasaas/memory --filter=@buildasaas/worker --concurrency=2` exited 0, 19 tasks / nine cached, 51.8s; memory 75 passed / 41 skipped, worker 121 passed / 18 skipped. Targeted `corepack pnpm exec vitest run src/reconcile.test.ts src/run-store.test.ts --maxWorkers=1 --minWorkers=1` in `packages/memory` exited 0, six tests, including an injected event-append failure and rollback. Targeted ESLint exited 0. `node scripts/verify-docs.mjs` exited 0.
- Docker Desktop was started for disposable PostgreSQL at 127.0.0.1:55432 and Redis at 127.0.0.1:56379. With the isolated database, `corepack pnpm exec vitest run src/reconcile.integration.test.ts --maxWorkers=1 --minWorkers=1` in `packages/memory` exited 0, seven tests / 9.4s. The concurrent-notice case was rerun after adding event-chain verification, exit 0, one passed / six filtered out. With both isolated services, the worker `src/concurrency.integration.test.ts` exited 0, five tests / 6.0s: it holds a real executor inside a stage while the sweep sees an aged run, verifies a notice and unchanged running state, then verifies successful completion. The event-log deduplication test uses multiple store instances but is not a full process-restart test.
- The two disposable audit containers were stopped and removed by Docker's `--rm` behavior after testing; other containers and volumes were not touched. Next: investigate a real crash and queue loss with an explicit recovery design; audit sandbox path races and policy boundaries; finish clean-clone reproduction and final-tree checks. The current readiness verdict remains NOT READY.

## 2026-10-31 — package policy binding

- At `4a009e5`, in `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/release.test.ts -t 'does not let a caller describe packaging' --maxWorkers=1 --minWorkers=1` exited 1: policy allowed only `read`, yet the real package handler invoked fake image-build and queue ports and the run succeeded. The supplied stage used `package` as its key and `read` as its action. This is a policy bypass available to an authenticated operator when release handling is configured; no real image, registry, deployment or model was touched.
- Added an optional handler-owned action/resource binding, enforced before stage policy and approval, and applied it to the package handler. This is a targeted repair, not a general solution: unbound handlers, mesh dispatch, incorrect handler classifications and caller-supplied retry-safety require further work (FA-013). Research scoring also calls the knowledge-write path while its public template calls it a read.
- Windows / Node 24.15.0 / pnpm-installed dependencies: the Corepack invocation was **BLOCKED**, exit 1, by `EPERM` reading the user's Corepack cache; running the checked-in installation's local Vitest and TypeScript entry points avoided it. `node ../../node_modules/typescript/bin/tsc -p tsconfig.json` in `packages/runtime` built the changed runtime, exit 0. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/release.test.ts --maxWorkers=1 --minWorkers=1` passed 12 tests, exit 0, 2.65s. In `packages/runtime`, the same runner on `src/executor.test.ts src/idempotency.test.ts` passed 23 tests, exit 0, 3.36s. `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` exited 0 in both packages; targeted ESLint on the five changed TypeScript files exited 0.
- Against disposable PostgreSQL at 127.0.0.1:55432 and Redis at 127.0.0.1:56379, `node ../../node_modules/vitest/vitest.mjs run src/boot.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 0, two tests / 4.92s. The second sends a forged `read` through a real queue and worker, checks the stored run is failed and includes `stage.denied`, and confirms the actual package handler never calls its fake builder or queue. The build/release ports are simulated, not an external integration test.
- Next: reproduce and fix unauthorized research memory writes; address trustworthy handler action and retry metadata more broadly; investigate lost dispatch and safe worker recovery. The readiness verdict remains NOT READY.

## 2026-10-31 — research knowledge write authorization

- At `6638bf4`, `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts -t 'does not write research findings' --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 1: a real executor with a read/web-only policy invoked the fake knowledge port twice from research scoring. The web, model and knowledge ports were simulated.
- `recordFindings` now asks policy for a project-scoped `write` before each observation and stops on a refusal or approval hold. It reports the stopped recording and count while retaining the ranked research result. The hold is not wired to an approval inbox; no knowledge write occurs until a later authorized run. A project kill switch is rechecked between observations. Broader handler action/retry authority remains open.
- Windows / Node 24.15.0: `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` passed 21 tests, exit 0, 3.14s. `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` in the same directory and targeted ESLint on the two changed TypeScript files exited 0. Tests include denied write, approval hold, mid-recording project kill switch, authorized write and database-error simulation; actual research database authorization is NOT RUN.
- A further high-priority concern is under investigation: one shared memory governor stores only its most recent retrieval, while multiple runs can use it. Interleaved project feedback may update the wrong project's retrieval scores; reproduce before claiming an impact. Next: test and fix this isolation issue, then continue handler authority and recovery work. Verdict remains NOT READY.

## 2026-10-31 — memory feedback isolation

- At `71a1df1`, `node ../../node_modules/vitest/vitest.mjs run src/governor.test.ts -t 'does not apply one project' --maxWorkers=1 --minWorkers=1` in `packages/memory` exited 1: after A retrieved, B retrieved, and A reported success, B's score dropped from 0.50 to 0.48. The worker's agent-path wiring shares a governor across runs. The observation concerns score contamination; it does not prove that project B's text was exposed to A.
- Removed the shared last-retrieval state. The governor now updates only explicitly supplied IDs; the agent path saves and clears its own retrieved IDs and the mesh path already passes its own. This changes the internal `feedback([], outcome)` behavior: callers must provide a third argument to decay retrieved-but-unused IDs. Raw IDs remain trusted internal inputs, repeat calls can reapply feedback, and concurrent updates to the same ID have no proven atomicity.
- Windows / Node 24.15.0: local TypeScript builds in `packages/memory` and `packages/runtime` exited 0; runtime and agent-runtime typechecks exited 0. Local Vitest package runs with `run --maxWorkers=1 --minWorkers=1`: memory 77 passed / 42 skipped, exit 0, 24.39s; runtime 166 passed / 3 skipped, exit 0, 17.30s; agent-runtime 89 passed, exit 0, 11.47s. The skips are service-gated and are not passes. A two-agent-path interleaving test using fake models, workspaces and an in-memory store passed.
- With disposable PostgreSQL at 127.0.0.1:55432, `node ../../node_modules/vitest/vitest.mjs run src/knowledge-scope.integration.test.ts --maxWorkers=1 --minWorkers=1` in `packages/memory` exited 0, six tests / 3.24s, including the cross-project feedback regression. The worker package's local Vitest suite also exited 0, 128 passed / 19 service-gated skipped, 29.47s. Targeted ESLint on the five changed TypeScript files exited 0. Next: complete remaining handler-authority and retry-safety protections, investigate recovery and rehearse a clean clone. Verdict remains NOT READY.

## 2026-10-31 — retry authority and sandbox status

- At `a8a816e`, `node ../../node_modules/vitest/vitest.mjs run src/idempotency.test.ts -t 'does not trust a request' --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 1: a fake effect ran twice when the caller set `retrySafe`, the first body errored after its effect, and a second attempt began before the first stored its terminal status. Claim release now requires both the request and the trusted local handler to opt in. Unannotated built-ins and mesh execution retain uncertain claims; this narrows retry behavior and is not crash recovery or exactly-once semantics.
- A separate fake-runner test exposed that the generic sandbox handler reported `timedOut: true, exitCode: 0` as success. It now reports timeout as unresolved regardless of the exit code; a non-zero non-timeout exit is a definite failed command, while its claim remains held. This result combination has not been observed with the real Docker runner, and other verification paths still need review.
- Windows / Node 24.15.0: local TypeScript build in `packages/runtime` and typecheck in `apps/worker` exited 0. Local Vitest package run in `packages/runtime`, `run --maxWorkers=1 --minWorkers=1`, exited 0, 169 passed / 3 skipped, 8.96s. Four affected worker test files passed 84 tests, exit 0, 6.78s. Targeted ESLint on the seven changed TypeScript files exited 0. With isolated PostgreSQL and Redis, `src/concurrency.integration.test.ts` passed six tests, and its new unsafe-claim test was rerun after the final runtime build: one passed / five filtered out, exit 0, 3.70s. The duplicate side effect is simulated; the new contention case uses real PostgreSQL but not the queue.
- Next: inspect timeout handling in the agent-path checks and acceptance leg, bind remaining handler actions, and investigate safe dispatch/recovery. Verdict remains NOT READY.

## 2026-10-31 — verification timeout classification

- At `24200ad`, with fake sandbox results carrying `timedOut: true` and `exitCode: 0`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'timed.out' --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 1: four tests showed a build check and an install reported as passed, code accepted despite the timed-out build, and QA shown to the reviewer as passed. The worker acceptance-leg regression also exited 1, reporting a timed-out acceptance case as passed. No real Docker result with this contradictory combination was observed.
- Install, build checks, QA and the worker's acceptance leg now require no timeout as well as exit code zero. QA is an advisory check at the last revision: the reviewer may still accept it after being shown the failure. Whether that failure is disclosed in the final result needs further review; the fix here does not remove the reviewer or human override paths.
- Windows / Node 24.15.0: after the fix the targeted runtime timeout cases passed four / 87 filtered, and the worker acceptance case passed one / 45 filtered. Local TypeScript build in `packages/runtime` and worker typecheck exited 0. `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts src/sandbox-handler.test.ts --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 0, 95 tests / 4.32s; the worker `src/agent-path.test.ts` exited 0, 46 tests / 4.05s. Targeted ESLint exited 0. All model, workspace and sandbox calls in these tests were simulated.
- Next: verify that an accepted advisory QA failure is visible in run results, address remaining handler policy binding, and investigate dispatch recovery. Verdict remains NOT READY.

## 2026-10-31 — failed acceptance and review gates

- At `981a9f2`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'does not report a successful run when a human approves' --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 1: an actual executor returned `succeeded` after a fake required acceptance case failed and a fake approval was granted. Separate standalone-review tests showed success could be returned with no evidence, or after tests but no code candidate. The ports in these reproductions were simulated.
- Approval at the revision bound now acknowledges a handoff; it cannot turn failed required checks or a failed review into success. The code stage remains unresolved, the test stage uses the failed evidence, and review requires passing evidence plus the code stage's candidate verdict. A missing in-memory session after restart now fails closed; it does not resume automatically. The QA specialist remains advisory and needs separate final-result disclosure review.
- Windows / Node 24.15.0: after the correction, the complete `src/agent-path.test.ts` suite in `packages/runtime` passed 94 tests, exit 0, 1.62s; after the final review-handler adjustment, the seven relevant human/review regressions passed, exit 0. Local runtime TypeScript build, worker typecheck and targeted ESLint exited 0. Worker `src/agent-path.test.ts` passed 46 tests, exit 0, 2.06s.
- With disposable PostgreSQL at 127.0.0.1:55432 and Redis at 127.0.0.1:56379, worker `src/agent-path.integration.test.ts` passed four tests, exit 0, 3.61s. A real queued worker persisted the failed-acceptance run as unresolved after an approved acknowledgment; model, sandbox, acceptance and approval were fakes. Next: verify final reporting for advisory QA failures, bind remaining handler actions and investigate safe dispatch/recovery. Verdict remains NOT READY.

## 2026-10-31 — advisory QA outcome disclosure

- At `709b3ef`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'timed-out QA command|configured advisory QA produced' --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 1: a reviewer could see a failed QA test, or QA could produce no test file, while the successful code-stage detail mentioned only passed checks and an accepted review. The model, sandbox and workspace were simulated.
- Agent-path evidence now includes a bounded `advisory QA passed/failed/skipped` detail, including the reason when available, so the code/test stage result and event timeline disclose it. QA remains non-blocking by design: success can still coexist with failed or missing advisory QA, and model review is not proof the failing test was wrong. Required build and acceptance checks remain separate gates.
- The first targeted post-fix test run exited 1 because the new test expected the words `no test file`, while the actual honest reason was `no QA tests: ... empty content`; the assertion was corrected to the actual reason. Windows / Node 24.15.0: `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` in `packages/runtime` then exited 0, 96 tests / 2.55s, including an actual executor/event-sink regression. Runtime TypeScript build, worker typecheck and targeted ESLint exited 0. With isolated PostgreSQL/Redis, the worker agent-path integration suite exited 0, four tests / 5.71s; its model, sandbox and acceptance ports were fake. Next: address remaining handler authority and dispatch/recovery; reproduce from a clean clone. Verdict remains NOT READY.

## 2026-10-31 — pending dispatch recovery

- Base before this change: `c5d519c`, branch `final-audit`. The previous producer first inserted a run intent and then sent the only request copy to Redis. A PostgreSQL-backed `apps/orchestrator/src/dispatch.integration.test.ts` reproduction with an injected enqueue failure exited 1: the run remained pending but the `dispatch_request` projection was null. This simulated a queue failure; no real process was killed in the pre-fix test.
- Migration `0018_pending_dispatch` and `PostgresRunStore.requestNew` now retain the request snapshot, target queue and retry settings atomically with the pending run. The worker's bounded dispatcher submits by stable BullMQ job ID and retains the data until `start`; the UI and API documentation distinguish recording from enqueueing. Internal research, release and repair submissions use the same insertion path, accepting identical retries for the same queue while rejecting conflicting content. A persistent fingerprint permits that check after the payload is cleared. The additive migration does not reconstruct historical rows.
- Windows / Node 24.15.0 / existing workspace dependencies. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/release.test.ts src/remediation-job.test.ts src/research-path.test.ts src/pending-dispatch.test.ts --maxWorkers=1 --minWorkers=1`: exit 0, 42 passed, 8.43s. In `apps/orchestrator`, the same runner on `src/dispatch.test.ts`: exit 0, three passed, 4.75s. In `packages/memory`, the same runner on `src/run-store.test.ts`: exit 0, five passed, 1.86s. The model, queue and other ports used in these unit suites were fakes.
- With disposable PostgreSQL `audit_recovery_20261031_v2` at `127.0.0.1:55432`, Redis at `127.0.0.1:56379`, and `BUILDASAAS_INTEGRATION_TESTS=1`, the worker `src/pending-dispatch.integration.test.ts` exited 0, three passed, 5.61s. It exercises same-request concurrency, queue isolation and conflict rejection; an injected lost acknowledgment after actual queue insertion; preserved job retry settings; and pending dispatch when a worker starts. Its model and effect handlers are fixtures, and it is not an OS-process crash test. Worker `src/boot.integration.test.ts` exited 0, two passed, 8.02s. With the same isolated database, the orchestrator `src/dispatch.integration.test.ts` exited 0, one passed, 6.18s.
- In `packages/workflow`, with `REDIS_INTEGRATION=1` and the isolated Redis URL, `node ../../node_modules/vitest/vitest.mjs run src/redis.integration.test.ts -t 'same job ID' --maxWorkers=1 --minWorkers=1` exited 0, one passed / four filtered, 1.14s. An earlier invocation omitted `REDIS_INTEGRATION=1`: five skipped, not a pass. BullMQ deduplication is only established while a job with that ID remains in Redis; it is not exactly-once effects.
- API `src/app.test.ts` exited 0, 18 passed, 5.45s, after the local API TypeScript build. Control UI TypeScript checking passed; its initial Vitest run failed at config loading because the sandbox denied a parent directory. The identical UI suite run with approved escalation exited 0, 21 passed, 10.22s. An initial targeted ESLint run found two issues; one intermediate worker build failed after the wrong cast was removed. Both were corrected; the final checks are recorded in the next checkpoint.
- With the same isolated Postgres and Redis, a fresh fixture token and `API_PORT=18937`, `node scripts/serve.mjs --smoke` exited 0, 4.58s: the real API, dispatcher and worker recorded a succeeded no-model fixture run with three events. Separately, `node $auditOutageScript` (an identical copy is in `evidence/dispatch-outage-check-2026-10-31.mjs.txt`) exited 0, 6.78s: the API accepted a pending request while a dedicated Redis port was unavailable; after creating a uniquely named disposable Redis container and starting the worker, that fixture run succeeded with three events. The test stopped only its own Redis container. Exact output and setup are in `evidence/dispatch-outage-2026-10-31.txt`. Neither run used a real model, sandbox, or irreversible effect.
- Residual: started-run recovery, worker fencing, retained failed jobs, old pending rows without payloads, and bounded Redis connection/shutdown remain open. During a separate five-second diagnostic against an unused Redis port, `BullMqEngine.start` remained pending; do not describe its queue calls as time-bounded. Pending request data can contain sensitive task context and remains in PostgreSQL until start; a fingerprint remains thereafter. The existing real-model evidence predates this change. Current verdict remains NOT READY.
- Final targeted checkpoint: local TypeScript builds of memory, workflow, worker, orchestrator and API exited 0; control UI typecheck exited 0. After the final source adjustment, worker `src/pending-dispatch.test.ts src/pending-dispatch.integration.test.ts` exited 0, five passed, 8.29s against the isolated services. Targeted ESLint on the changed TypeScript files exited 0. `node scripts/verify-docs.mjs` initially exited 1 after interpreting ordinary prose as a script claim; after correcting that wording it exited 0. `git diff --check` exited 0 with line-ending warnings only. The full repository verification and clean-clone rehearsal have not been rerun.
- Next three actions: (1) investigate and reproduce remaining handler/mesh authorization bypasses; (2) validate started-work recovery and fencing; (3) repeat the documented demonstration from a clean environment without spending an unapproved paid budget. Reproduction commands: set `DATABASE_URL=postgres://audit:audit-only@127.0.0.1:55432/audit_recovery_20261031_v2`, `REDIS_URL=redis://127.0.0.1:56379`, `BUILDASAAS_INTEGRATION_TESTS=1`, then run the worker and orchestrator integration files named above with one Vitest worker. Use only isolated test services.

## 2026-10-31 — research specification policy binding

- Base `3898a4e`, branch `final-audit`. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts -t 'specification generation under read-only' --maxWorkers=1 --minWorkers=1` exited 1: the forged `read` stage succeeded despite `generate` being absent from the policy allowlist. A diagnostic assertion showed two fake source fetches, four fake model calls and one fake build submission after a fake approval. No actual external effect occurred.
- Bound the registered `specify` handler to `generate` on `research:specification`, matching the public request template. The executor now rejects a forged action or resource before running it. With correctly described input, policy and executor-level approval still apply; the internal scope approval remains separate. Other unbound handlers and mesh dispatch remain open under FA-013.
- Windows / Node 24.15.0: the full `src/research-path.test.ts` suite exited 0, 25 passed, 3.20s. It covers denial before fake fetch/model/build effects, a resource mismatch, a held approval and the permitted path. `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` in the worker and targeted ESLint on its three changed files exited 0. With the isolated PostgreSQL database `audit_recovery_20261031_v2`, Redis on `127.0.0.1:56379` and `BUILDASAAS_INTEGRATION_TESTS=1`, `src/boot.integration.test.ts` exited 0, three passed, 5.08s. The new test used the actual worker, queue and database with the research handler and fake source/model ports; it is not a live research or approval-inbox test.
- Next three actions: (1) inspect remaining handler and mesh authority using targeted reproductions; (2) investigate started-run ownership and safe recovery; (3) complete clean-environment demonstration and repository-wide verification. Readiness remains NOT READY.

## 2026-10-31 — acceptance policy recheck

- Base `c82e136`, branch `final-audit`. In `packages/runtime`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'rechecks policy before acceptance' --maxWorkers=1 --minWorkers=1` exited 1: after a fake build check engaged a simulated global kill switch, fake acceptance still ran once and the stage succeeded. No Docker command or real kill-switch change occurred.
- `runChecks` now reauthorizes `sandbox_exec` before acceptance and gives the acceptance port a per-case callback. The worker's built-in sandbox acceptance invokes the callback before each command. The callback is optional for compatibility: custom ports may ignore it, so only the initial runtime check is guaranteed for those ports. The worker's kill-switch snapshot is periodically refreshed, not instantaneous; already-started subprocesses are not cancelled by this change.
- Windows / Node 24.15.0: the final runtime `src/agent-path.test.ts` suite exited 0, 98 passed, 2.28s; the worker `src/agent-path.test.ts` suite exited 0, 47 passed, 3.82s. Runtime build, worker typecheck and targeted ESLint exited 0. With isolated PostgreSQL `audit_recovery_20261031_v2` and Redis on `127.0.0.1:56379`, worker `src/agent-path.integration.test.ts` exited 0, four passed, 5.99s; model, sandbox and acceptance ports were fakes, and the new timing scenario is covered by unit tests only.
- Next three actions: (1) verify that network-enabled checks cannot bypass egress policy; (2) inspect remaining unbound handler and mesh authority; (3) investigate started-run recovery and run clean-environment verification. Verdict remains NOT READY.

## 2026-10-31 — check and acceptance egress policy

- Base `596f9c7`, branch `final-audit`. In `packages/runtime`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'network-enabled build check' --maxWorkers=1 --minWorkers=1` exited 1: a fake runner received a request with a configured host even though policy omitted `egress`. A second targeted test for a policy denial before network-enabled acceptance also exited 1; fake acceptance ran once. No actual network or Docker operation occurred.
- The agent path now authorizes `egress` for each configured check host before a build check and before acceptance, including each built-in acceptance case via the existing callback. This is separate from the trusted proxy host allowlist. It intentionally rejects previously configured network-enabled runs unless the action is allowed; offline checks are unchanged. Custom acceptance ports may ignore the callback and checks cannot stop an already-running command.
- Windows / Node 24.15.0: the complete runtime `src/agent-path.test.ts` suite exited 0, 101 passed, 4.16s; a subsequently added per-case egress regression exited 0, one passed / 101 filtered, 1.28s. Runtime TypeScript build, worker typecheck and targeted ESLint exited 0. Worker `src/agent-path.test.ts` exited 0, 47 passed, 6.70s. With isolated PostgreSQL `audit_recovery_20261031_v2` and Redis at `127.0.0.1:56379`, worker `src/agent-path.integration.test.ts` exited 0, four passed, 9.11s; model, sandbox and acceptance were fake, and no network-enabled integration was run.
- Next three actions: (1) inspect remaining unbound handler and mesh authority; (2) investigate started-run recovery and fencing; (3) repeat the demonstration from a clean environment and run final verification. Verdict remains NOT READY.

## 2026-10-31 — repository lint checkpoint

- At `c96d2c9`, Windows / Node 24.15.0, `node node_modules/eslint/bin/eslint.js .` exited 1 because the preserved standalone outage script was outside TypeScript's project service. The script and its recorded output were not discarded; it was renamed to `.mjs.txt`, matching the repository's existing convention for evidence, and its references were corrected.
- The same repository-wide lint command then exited 0 in 56.84s with that evidence-file change. This validates lint only, not the full repository verification or a clean installation. Next: commit the evidence correction, run a clean-checkout startup rehearsal and continue the open security/recovery audit.

## 2026-10-31 — clean local-clone rehearsal and provider parsing defect

- Cloned the committed `final-audit` worktree locally into the separate `BUILDASAAS-audit-rehearsal-20261031` directory at `6872983980f9340370d359c7028385ee94de4385`; this was not a GitHub clone and does not prove the remote contains these local commits. The original dirty checkout was not modified. Windows / Node 24.15.0: `corepack pnpm install --frozen-lockfile --offline` in the clone exited 0, 6.5s, 297 packages reused / zero downloaded; the allowed `msgpackr-extract` install hook ran. The existing package cache was used, so this does not establish an uncached online installation.
- `corepack pnpm exec turbo run build --filter=@buildasaas/api --filter=@buildasaas/worker --concurrency=2` in the clone exited 0, 20 tasks / zero cached, 32.986s. With a new isolated `audit_clean_20261031` database and separate Redis on `127.0.0.1:56381`, `node scripts/serve.mjs --smoke` exited 0, 5.05s: API and worker started, and a no-model fixture run succeeded with three events. This does not prove a genuine task or live model integration.
- Two bounded real-provider rehearsals, executed as `node $auditLiveScript` and `node $auditRetryScript` with the sanitized scripts preserved under `evidence/demo-2026-10-31/`, both exited 1 with `unresolved` runs. The public provider catalog listed `poolside/laguna-s-2.1-free` and `reflection/beam:free`, but the Laguna request returned model-not-found and said its free tier had ended. A changed attempt using `inclusionai/ling-3.1-flash-1019:free` reached the application response parser and then failed reading `reasoning_tokens` from null. Neither run recorded a model-usage event or completed an engineering task; actual token use and billing for the second response are unknown. No paid fallback was enabled. Raw sanitized run records, event timelines, service logs, and scripts are preserved in the evidence directory. Models were external and received only the controlled fixture context.
- At base `6872983`, the new offline tests reproduced the exact null-detail exception in both normal and streaming OpenAI-compatible responses. The first sandboxed Vitest invocation was BLOCKED by the config loader's denied parent-directory access; the escalated targeted normal and streaming tests each exited 1 before the fix. The adapter now accepts absent/null detail objects, retains reported total usage, and distinguishes unknown reasoning from an explicit zero. With `LIVE_MODEL` unset, the full model-gateway Vitest suite exited 0, 106 passed, 7.34s; a subsequently added reported-usage-on-error test exited 0, one passed / 46 filtered, 10.59s. The local TypeScript build and targeted ESLint exited 0. No live provider was used in those suites.
- Source review also found that an error without reported usage releases the gateway's reservations even when a provider may have processed the request (FA-024); no billing amount is established. Next three actions: (1) commit and retest the null-detail fix using the same bounded free-model fixture; (2) reproduce and address unknown-usage budget accounting without presenting estimates as actual bills; (3) continue remaining policy and started-run recovery work. Verdict remains NOT READY.

## 2026-10-31 — model-backed local-clone demonstration

- The isolated local clone was fast-forwarded from `6872983` to `bd5e7ae`, preserving the earlier untracked rehearsal data. `corepack pnpm exec turbo run build --filter=@buildasaas/api --filter=@buildasaas/worker --concurrency=2` exited 0, 20 tasks / eight cached, 46.611s. It used the previously installed local dependencies, not a fresh operating system or an uncached download.
- `node $auditFixedScript` reran the free Ling/Beam fixture after the parser fix. The real Ling planning response completed and recorded 413 input / 722 output tokens, so the original null-detail failure no longer blocked that response. The code request then received HTTP 400 because the model did not support the requested JSON output mode; the run was `unresolved`, exit 1. A bounded 128-output-token capability probe subsequently observed HTTP 400 for the free Glyph model's JSON mode and HTTP 200 with valid JSON for Beam. No paid fallback was enabled. These failures and the probe summary are preserved in `evidence/demo-2026-10-31/`.
- `node $auditDeepseekScript` then ran the requested DeepSeek V4.1 Flash with Beam on the same updated local clone, isolated database and separate Redis. It exited 0: run `audit-clean-deepseek-20261031-d9e70f67` persisted `succeeded` with four stage-success events and three real model-usage events; `src/add.mjs` became `return a + b`. Two DeepSeek calls recorded 1,155 input / 1,490 output tokens and Beam recorded 605 input / 298 output tokens. Conservative configured estimates were $0.0021345 and $0.0005391 respectively; these are not a provider invoice, and the provider advertised Beam as free. The configured $0.02 estimated cap was per route and is not a guaranteed billing limit.
- The built-in check and acceptance both used the seeded workspace test; they were not independent of each other. The test file's SHA-256 matched the seed (`1622D2BEA17DF7D4E1B90F3755B0E663A41C16EF805601861953B0D9EB95F3D3`). Afterward a separately authored seven-case check passed in a read-only, network-disabled container. The application used its workspace and sandbox interfaces; general model tool-calling capability was not established. The test workspace was manually seeded. Request-to-finish time was about 102s. The run record, timeline, generated file, independent output, service log and sanitized script are preserved in the evidence directory.
- The first documentation-gate run after recording the demo exited 1 because it interpreted the seeded workspace test name as a repository path; the prose was corrected before rerunning the gate. Next three actions: (1) reproduce and address unknown-usage budget accounting (FA-024); (2) inspect remaining unbound handler and mesh authority and started-run recovery; (3) complete full verification and honest evaluation without tuning the held-out split. The local clone and test data remain for inspection. Verdict remains NOT READY.

## 2026-10-31 — unknown provider usage reservations

- At base `04c94be`, in `packages/model-gateway`, the offline targeted normal and streaming regressions (`node ../../node_modules/vitest/vitest.mjs run src/index.test.ts src/stream.test.ts -t 'holds budget when' --maxWorkers=1 --minWorkers=1`) exited 1: both simulated a provider attempt followed by a lost connection without usage, and both observed the token and USD reservations released. No real provider call or charge occurred in the regression.
- After an adapter is invoked, the gateway now retains any configured reservations when usage is unknown, warns, and records a separate unknown-attempt estimate in `InMemoryCostLedger`; it does not add the estimate to the priced ledger as a known charge. Before-call cap refusals still release the token reservation. Early-terminated streams now retain their reservation instead of presenting an estimate as reported usage. This deliberately trades available headroom for caution; a provider error that was actually free can still consume headroom.
- Windows / Node 24.15.0: the targeted post-fix suite exited 0, six passed / 58 filtered, 19.00s. The complete offline model-gateway suite, with `LIVE_MODEL` unset and elevated config-loader access, exited 0, 112 passed, 9.92s. It includes a later fallback succeeding while the earlier unknown attempt remains separate, pre-call refusals, and reported error usage. Model-gateway TypeScript build, worker and benchmark typechecks, and targeted ESLint exited 0. No live model was called in these tests.
- Residual: holds and unknown-attempt records are process-local, custom ledgers can omit the optional hook, and the benchmark pass ledger and aggregate cost metrics still ignore unknown attempts. Successful responses with missing usage and the quality of the token estimate require further investigation. The configured cap is not a guaranteed provider bill. Next three actions: (1) test missing usage on successful responses and inaccurate reservation inputs; (2) prevent misleading benchmark cost reporting; (3) continue handler authority and started-run recovery. Verdict remains NOT READY.

## 2026-11-01 — missing successful-response usage

- Base `9349d63`, branch `final-audit`. With `LIVE_MODEL` unset, `node ../../node_modules/vitest/vitest.mjs run src/index.test.ts src/stream.test.ts -t 'successful.*missing usage' --maxWorkers=1 --minWorkers=1` in `packages/model-gateway` exited 1, three failing / 65 filtered, 2.94s. Simulated HTTP 200 responses with null or partial usage and a completed stream without usage were accepted instead of failing; the null response recorded zero tokens and zero cost. No live model was called.
- The OpenAI-compatible adapter now treats missing, partial or invalid token counts as unknown usage, including on completed streams. The gateway retains configured estimated reservations and does not add a fabricated known-cost entry. Explicitly reported zero counts remain accepted. Providers omitting usage can no longer complete through this adapter, and streaming consumers may already have received partial text. Other adapters and benchmark cost aggregation remain to be audited; unknown reservations are still process-local.
- Windows / Node 24.15.0: `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` in `packages/model-gateway`, with `LIVE_MODEL` unset and elevated config-loader access, exited 0, 118 passed, 5.26s. The suite used fake provider responses. `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` in the same directory exited 0. From repository root, targeted ESLint for the adapter and two changed test files exited 0. Full repository verification and a new live-model run were NOT RUN.
- Next three actions: (1) investigate omitted system messages in pre-call estimates, while retaining the documented heuristic limitation; (2) prevent benchmark totals from concealing unknown usage; (3) investigate remaining handler authority and started-run recovery. Reproduce with the first command above. Verdict remains NOT READY.

## 2026-11-01 — system-message reservation estimate

- Base `a0c97d9`. With `LIVE_MODEL` unset, `node ../../node_modules/vitest/vitest.mjs run src/security.test.ts -t 'includes the system message' --maxWorkers=1 --minWorkers=1` in `packages/model-gateway` exited 1: adding a 4,000-character system message left the estimated reservation at 18 instead of 1,018. The provider adapters send the system message, but `estimateTokens` counted only the user prompt and output allowance. No model was called.
- The estimate now includes the system message with the same character-based heuristic. This improves the reservation but is not a billing bound: actual tokenization and framing vary, the combined estimate is capped, and process-local reservations do not survive restart. Larger estimates may reject calls previously allowed by a configured budget.
- Windows / Node 24.15.0: the full offline gateway suite (`node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1`, `LIVE_MODEL` unset, elevated config-loader access) exited 0, 119 passed, 4.79s. Gateway TypeScript no-emit check and targeted ESLint on the two changed files exited 0. Full repository checks and live verification were NOT RUN.
- Next: address benchmark reporting of unknown usage, audit other provider adapters, and continue handler authority and started-run recovery. Verdict remains NOT READY.

## 2026-11-01 — fail closed on corrupt benchmark pass ledgers

- Base `76e65ea`, branch `final-audit`. With `LIVE_MODEL` unset, `node ../node_modules/vitest/vitest.mjs run src/pass-budget.test.ts --maxWorkers=1 --minWorkers=1` in `benchmark` exited 1: two new offline regressions showed corrupt JSON and invalid fields were accepted as a zero-spend ledger. The old tests explicitly asserted that incorrect behavior. The CLI reads the ledger before live pass preflight; no live model or spend was involved in this reproduction.
- `readPassLedger` now rejects malformed or unreadable existing files rather than silently resetting them, and preserves their contents. A genuinely absent path still creates an empty pass. The benchmark self-test's old assertion was updated to require refusal. A comment incorrectly claiming concurrent read-modify-write safety was corrected; this change does not make updates atomic or recover spend lost before a record is written. Unknown provider usage still does not reach benchmark accounting; live comparisons remain blocked in `05-EVALUATION.md`.
- Windows / Node 24.15.0: the targeted Vitest command above exited 0, 11 passed, 0.58s. Benchmark `node ../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`, its TypeScript build, and targeted ESLint on the four changed files exited 0. A compiled `node dist/cli.js capstone --confirm-live --root $auditLedgerRoot` check with a fresh temporary root, corrupt ledger and `LIVE_MODEL=1` exited 1 before loading provider configuration or making a model call; its wrapper exited 0 on the expected refusal. The offline harness self-test is running and its final result will be recorded separately. No full repository or live benchmark verification was run.
- Next: propagate unknown usage into benchmark records, metrics and the pass ledger; audit other provider adapters; investigate remaining handler authority and started-run recovery. Verdict remains NOT READY.

## 2026-11-01 — Anthropic missing-usage accounting

- Base `76e65ea`, while the separate benchmark ledger repair was in progress. With `LIVE_MODEL` unset, `node ../../node_modules/vitest/vitest.mjs run src/index.test.ts src/stream.test.ts -t 'Anthropic usage accounting|Anthropic stream finishes' --maxWorkers=1 --minWorkers=1` in `packages/model-gateway` exited 1: four offline regressions showed normal responses with null, partial or negative counts and a completed stream with no final output count were accepted. The null response recorded zero tokens and cost. No live provider was called.
- The Anthropic adapter now rejects invalid or absent response counts and requires both start input and a later cumulative output count on completed streams. Error or truncated streams retain unknown-usage reservations instead of claiming an intermediate count as the complete cost. Explicit zero counts remain valid. This reduces compatibility with providers omitting usage, cannot retract text already streamed, and does not prove invoice accuracy or account for every provider-specific usage component.
- Windows / Node 24.15.0: after the implementation the full offline gateway suite initially failed two old assertions that treated initial stream usage as a final charge; those assertions were changed to require retained unknown usage. A subsequent run failed one new assertion because the gateway actually retried three times; the assertion was corrected to require three unknown attempts. `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` then exited 0, 123 passed, 11.59s. After adding explicit-zero and post-usage disconnect coverage, the targeted normal and stream command exited 0, six passed / 70 filtered, 4.00s. Gateway TypeScript no-emit and targeted ESLint exited 0. No live Anthropic call or full repository verification was run.
- Next: propagate unknown usage into benchmark reporting and pass accounting, investigate worker ownership and remaining handler authority, then run final integration and repository checks. Verdict remains NOT READY.

## 2026-11-01 — benchmark unknown-usage reporting

- At base `8235ede`, `node ../node_modules/vitest/vitest.mjs run src/live-executor.test.ts src/metrics.test.ts -t 'unknown provider usage|provider attempt has unknown usage' --maxWorkers=1 --minWorkers=1` in `benchmark`, with `LIVE_MODEL` unset, exited 1: two offline regressions found that a fake provider error's unknown attempt was omitted from its task record and that incomplete token totals still appeared as numbers. A later targeted `src/reporter.test.ts` regression also exited 1 because an incomplete repeat was omitted from a numeric cost mean. The tests used temporary fixtures and no live provider.
- New live task records copy unknown attempts separately from known reported usage. Aggregate token and cost metrics become null with a reason if any run has unknown usage; legacy live records without the new marker are also treated as incomplete. Repeat means and ranges are withheld when an incomplete repeat would otherwise be dropped. Per-task numeric usage and cost remain known-only subtotals. This does not yet repair pass ledger accounting or all live evaluation entry points, and live comparison remains blocked.
- Windows / Node 24.15.0: `node ../node_modules/vitest/vitest.mjs run src/live-executor.test.ts src/metrics.test.ts src/reporter.test.ts src/pass-budget.test.ts --maxWorkers=1 --minWorkers=1` with `LIVE_MODEL` unset and elevated config-loader access exited 0, 128 passed, 14.74s; provider and sandbox ports were fakes. Benchmark TypeScript no-emit and targeted ESLint on the seven changed files exited 0. No live model or benchmark evaluation was run.
- The separate offline ledger harness check begun at `76e65ea` with the `bb2a46b` changes in the worktree completed: `node ../node_modules/vitest/vitest.mjs run src/self-test.test.ts -t 'passes every check against the shipped corpus' --maxWorkers=1 --minWorkers=1` exited 0, one passed / two filtered, 617.43s. It used harness fixtures and corpus verification, not a live-model benchmark. `Get-CimInstance` without escalation could not inspect the process; an elevated process-tree inspection confirmed an active fixture child while it ran.
- Next: propagate uncertainty into durable pass accounting and every live evaluation entry point, then investigate remaining handler authority and started-run recovery. No full repository verification on this tree has been run. Verdict remains NOT READY.

## 2026-11-01 — bind worker agent-stage authorization

- At base `b521965`, in `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'forged read action' --maxWorkers=1 --minWorkers=1` exited 1. A diagnostic rerun showed a `code` stage presented as `read` under a read-only policy invoked the fake model once and then failed when its inner write was denied; the expected behavior was denial before the model. No actual provider call or unauthorized file write occurred.
- The worker's four agent-path registrations now bind their action/resource to `AGENT_PATH_STAGE_SPECS`; a missing definition fails registration. The executor rejects mismatches before the handler and its model, filesystem or sandbox effects. This makes noncanonical requests fail closed and does not bind alternate mesh dispatch or prove separate policy authorization for model calls.
- Windows / Node 24.15.0: the full `src/agent-path.test.ts` suite exited 0, 52 passed, 2.40s; a subsequently added missing-approval case exited 0, one passed / 52 filtered, 3.18s. Worker TypeScript no-emit and targeted ESLint exited 0 before that final test addition. With isolated PostgreSQL `audit_recovery_20261031_v2`, Redis `127.0.0.1:56379`, and `BUILDASAAS_INTEGRATION_TESTS=1`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, five passed, 7.99s. The new real-worker test persisted a failed verdict and denial event before any fake model call or workspace creation; provider, sandbox and acceptance were fixtures.
- Next: audit remaining research/mesh handler authorities, implement durable uncertainty accounting for the benchmark pass, and investigate started-run recovery and fencing. Full repository verification on this tree and a live-model rerun remain NOT RUN. Verdict remains NOT READY.

## 2026-11-01 — authorize research model calls

- Base `ebbf260`, branch `final-audit`. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts -t 'does not call the research model' --maxWorkers=1 --minWorkers=1` exited 1: a `normalize` stage under a policy allowing read and web access but not `model_call` made two fake model calls and succeeded. No real provider was contacted.
- Research extraction, clustering and specification drafting now check `model_call` on `model:research` before each model completion, carrying the supplied project ID into policy context. Policy failures are not swallowed as extraction errors or grouping fallback. The action must now be explicitly allowed in `POLICY_ALLOWED_ACTIONS`; `.env.example` documents it. The first full offline run after the change exited 1 with 16 failures because existing fixture policies did not grant the new action; those fixture policies were updated where their scenarios intended model calls, while the denial regression retained its restricted policy.
- Windows / Node 24.15.0: `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts --maxWorkers=1 --minWorkers=1` then exited 0, 30 passed, 2.36s. A later approval-held model case exited 0, one passed / 30 filtered, 4.53s. Worker TypeScript no-emit and targeted ESLint exited 0 before the last test addition. With isolated PostgreSQL `audit_recovery_20261031_v2`, Redis `127.0.0.1:56379` and `BUILDASAAS_INTEGRATION_TESTS=1`, `src/boot.integration.test.ts` exited 0, four passed, 6.27s: the real worker recorded a failed stage after one fake fetch and before any fake model call. Model, fetch and release ports were fixtures.
- A held internal model operation fails rather than entering the approval inbox; the project ID remains caller supplied, and agent-path model calls are not covered. Next: investigate agent-path model authorization and project binding, remaining mesh authority, durable benchmark uncertainty accounting and started-run recovery. Full repository and live-model verification remain NOT RUN. Verdict remains NOT READY.

## 2026-11-01 — authorize agent-path model completions

- Base `e809472`, branch `final-audit`. In `packages/runtime`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'model_call is not authorized|advisory rules guard' --maxWorkers=1 --minWorkers=1` exited 1: two fake-model regressions observed a planner call despite missing `model_call` permission, and a separate rules-guard path invoked both reviewer and coder. No real provider was called. After adding the check, another targeted test showed the advisory guard swallowed a thrown policy error and the coder still ran; that error now fails the stage. A further targeted test showed concurrent QA denial could be hidden by a successful plan; the plan now waits for QA to settle.
- The six agent-path logical model completion sites now check `model_call` on the coder or reviewer role, passing the supplied project ID into policy context. Policy refusals are not converted into revision feedback or silently ignored by the rules guard. Missing internal approval fails rather than opening an inbox. `POLICY_ALLOWED_ACTIONS` must include `model_call` for the agent path; `.env.example` and the demonstration runbook were updated. Gateway-level retries, fallbacks, already-running requests and caller-controlled project identity remain open limitations.
- The offline benchmark reduced path also checks model policy. A regression showed its former policy hash remained unchanged when the gated allowlist changed; the gated hash now includes that list. Another regression showed the reduced baseline made no policy decisions for its model calls; it now makes one before each logical planner and coder call. This is a methodological change and does not validate historical comparisons. No held-out task or live benchmark was run.
- Windows / Node 24.15.0: the initial full `src/agent-path.test.ts` run exited 1 with 69 failures because existing fixtures omitted the newly required action; after updating the default fixture, five remaining fixture-policy failures were corrected without relaxing their original assertions. The full runtime suite (`node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1`) initially exited 1 with four context-selection fixtures missing the action; after updating them, it exited 0, 192 passed and three Docker integration tests skipped, 9.32s. Runtime TypeScript build and worker and benchmark no-emit checks exited 0. The worker `src/agent-path.test.ts` suite exited 0, 53 passed, 3.74s. The benchmark `src/live-executor.test.ts src/capstone.test.ts` suites, `LIVE_MODEL` unset, exited 0, 88 passed, 11.36s. Model and sandbox ports in those suites were fakes.
- With isolated PostgreSQL `audit_recovery_20261031_v2`, Redis `127.0.0.1:56379` and `BUILDASAAS_INTEGRATION_TESTS=1`, worker `src/agent-path.integration.test.ts` exited 0, six passed, 7.32s. The new test used the real worker, database and queue to persist a failed stage without invoking its fake model when `model_call` was denied. The three Docker runtime tests were skipped; their setup pulls an image and they were not run in this checkpoint. Targeted ESLint is recorded at the final checkpoint. No live model or full repository verification was run.
- Next: enforce policy across gateway retries and fallbacks and establish trustworthy project identity, repair durable benchmark uncertainty accounting, and investigate started-run recovery/fencing. The updated demonstration procedure needs a live-model rehearsal. Verdict remains NOT READY.

## 2026-11-01 — current-tree model-backed rehearsal

- At committed code `98000b5707bccc0c69222d5d6e4916da28c96faa`, the separate local rehearsal clone was fast-forwarded from `bd5e7ae` without removing its untracked experiment data. It reused its existing dependencies and the isolated `audit_clean_20261031` PostgreSQL database and Redis on port 56381. This is not a clean GitHub clone, uncached installation or fresh operating system. The first `corepack pnpm exec turbo run build --filter=@buildasaas/api --filter=@buildasaas/worker --concurrency=2` attempt was BLOCKED by denied access to the local Corepack cache; the approved retry exited 0, 20 tasks successful, eight cached, 22.729s.
- The provider's published [model list](https://commandcode.ai/models) was checked for DeepSeek pricing before the run. `node .audit-policy-model-20261101.mjs` in the clone, with the user's key supplied through an environment variable and `POLICY_ALLOWED_ACTIONS=read,write,sandbox_exec,model_call`, exited 0. The fresh manually seeded run `audit-policy-model-20261101-bb7b1961` reached `succeeded` through the API, PostgreSQL, Redis/BullMQ and worker, with four successful stages and three actual model-usage events. The script's configured estimated cap was $0.02 per route; that is not a guaranteed billing limit.
- DeepSeek V4.1 Flash reported 1,143 input / 676 output tokens and a configured gateway estimate of $0.0011541 over planning and coding. The Beam reviewer reported 593 input / 405 output tokens and a configured estimate of $0.0006639. The latter uses conservative configured rates despite the model's `:free` identifier. Neither estimate is a provider invoice. The generated addition function passed the seeded test and a separately authored seven-case post-run check inside a read-only, network-disabled container; the seeded test's SHA-256 matched its fixture. Built-in check and acceptance shared that seeded test.
- Sanitized records, timeline, generated file, independent-check output, service log and exact rehearsal script are preserved under `evidence/demo-2026-11-01/`. The first copy scan halted before copying because the script contained its deliberately disposable fixture token; a follow-up per-file scan confirmed the real model key was absent from every artifact and that the fixture token appeared only in the script. No real credential was committed. The run record's database completion timestamp precedes the final stage-event timestamps; those sources use different clocks and their relationship at execution remains unverified. Event sequence, not cross-clock ordering, is the available ordering evidence.
- A separate read-only `node --input-type=module -` check against the isolated database exited 0: the recorded status was `succeeded`, all four stage-effect rows were marked applied, and `PostgresEventLog.verify()` returned valid. Its exact input and JSON result are preserved in the evidence directory. This does not prove exactly-once external effects.
- Next: address policy rechecks for gateway retries and fallback, trustworthy project identity and remaining handler authority; repair benchmark pass accounting for unknown usage; investigate started-run recovery and fencing. Full repository verification remains NOT RUN on this tree. A single small success does not establish reliability; verdict remains NOT READY.

## 2026-11-01 — provider-attempt policy checks

- On branch `final-audit` at base `bc8fa4e`, the offline worker regression `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'does not retry a provider' --maxWorkers=1 --minWorkers=1` exited 1: a fake HTTP 500 activated a kill switch, but a second fake provider request succeeded and the plan completed. No external model was invoked. The default gateway now invokes a supplied policy guard before each normal or streaming provider attempt; agent, research and reduced benchmark callers supply it. Guard refusal escapes retry/fallback handling. Guarded semantic-cache requests fail closed because the embedding attempt is not guarded. FA-033 records the scope and unresolved limitations.
- Windows / Node 24.15.0, `LIVE_MODEL` unset; commands used local Vitest workers. In `packages/model-gateway`, `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 128 passed, 5.70s. In `packages/runtime`, the same command exited 0, 192 passed and three Docker tests skipped, 8.50s. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts src/research-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 86 passed, 3.63s. In `benchmark`, `node ../node_modules/vitest/vitest.mjs run src/live-executor.test.ts src/capstone.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 88 passed, 10.10s. All model calls in these suites were fixtures.
- Before those passing reruns, the worker suite exited 1 with one stale fake response missing mandatory usage (85 passed), and the benchmark suite exited 1 because its assertion expected two policy checks instead of logical and attempt checks (87 passed). The fake response and expectation were corrected. The first worker typecheck exited 1 because the new test omitted the required global kill-switch `scopeRef`; after correction, worker, gateway, runtime, research and benchmark `tsc -p tsconfig.json --noEmit` checks exited 0. A first targeted ESLint run exited 1 on a test callback declared async without an await; the callback was corrected and its rerun is recorded below.
- With isolated `audit_recovery_20261031_v2` PostgreSQL on port 55432, Redis on port 56379 and `BUILDASAAS_INTEGRATION_TESTS=1`, worker `node ../../node_modules/vitest/vitest.mjs run src/agent-path.integration.test.ts src/boot.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 10 passed, 7.56s. This used fake model and runner ports; it does not verify live-provider retry behavior. The most recent real-model rehearsal remains the earlier `98000b5` run, before these changes.
- Targeted ESLint on all 12 changed TypeScript files exited 0 after the callback correction; the corrected asynchronous refusal regression exited 0, one passed / 60 filtered. `node scripts/verify-docs.mjs` and `git diff --check` exited 0. Commit reference: see Git history.
- Next: (1) investigate durable unknown-usage accounting and pass-budget uncertainty; (2) address trusted project identity and remaining policy boundaries; (3) investigate started-run recovery/fencing and repeat the documented real-model demonstration on the eventual release tree. Full final-tree verification remains NOT RUN; verdict remains NOT READY.

## 2026-11-01 — partial pass-ledger uncertainty repair

- At base `e020522`, in `benchmark` with `LIVE_MODEL` unset, `node ../node_modules/vitest/vitest.mjs run src/pass-budget.test.ts -t 'persists unknown usage' --maxWorkers=1 --minWorkers=1` exited 1: a fake unknown-usage input was absent from the saved ledger. No provider was contacted. FA-034 records the reproduction and scope.
- The normal live benchmark records an explicit unknown-usage marker before stopping when its completed task has missing or unknown usage. Subsequent live `run`, `calibrate`, `capstone` and `learn` preflights reject marked ledgers and nonempty legacy ledgers lacking a completeness marker. A runner fixture shows the next task is not started after an incomplete result. Existing ledger files are preserved, and no automatic reconciliation or marker-clearing workflow is claimed.
- Windows / Node 24.15.0, `LIVE_MODEL` unset: in `benchmark`, `node ../node_modules/vitest/vitest.mjs run src/pass-budget.test.ts src/runner.test.ts src/live-executor.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 117 passed, 13.13s, all provider calls faked. `node ../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` exited 0. Targeted ESLint on the four changed TypeScript files, `node scripts/verify-docs.mjs`, and `git diff --check` exited 0. Commit reference: see Git history.
- This is not durable complete accounting: calibration, capstone and learning can still call models before recording unknown usage, and their unmarked ledgers are then refused on the next preflight. Concurrent updates, missing files, process crashes and errors before recording remain unresolved. No new live evaluation was run; held-out tasks remain untouched. Next: (1) design complete pass accounting across all live paths and crashes; (2) investigate project identity and authorization boundaries; (3) investigate started-run recovery and fencing. Verdict remains NOT READY.

## 2026-11-01 — research policy error propagation

- At base `b292d0a`, in `apps/worker` with `LIVE_MODEL` unset, `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts -t 'policy check errors during grouping' --maxWorkers=1 --minWorkers=1` exited 1: after two fake extraction calls, a fake policy exception was treated as a grouping failure and the stage succeeded. No unauthorized model call was demonstrated. The research authorization helper now converts policy-check exceptions into a sanitized failed stage, so the grouping fallback cannot hide them. See FA-035.
- Windows / Node 24.15.0, with fake providers: `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 87 passed, 6.42s. Worker `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` exited 0. Targeted ESLint, documentation gate and `git diff --check` are recorded at the commit checkpoint. This was not a live-model or service-backed failure injection. Commit reference: see Git history.
- Next: complete pass accounting across live paths and crashes; investigate trustworthy project identity and other policy boundaries; investigate started-run recovery/fencing. The latest real-model rehearsal predates the two policy fixes. Full final-tree verification remains NOT RUN and the verdict remains NOT READY.

## 2026-11-01 — research fetch authorization at each attempt

- At base `334449d`, the offline worker test `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts -t 'stops fetching when a kill switch' --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 1: after the first fake source activated a global kill switch, a second fake source was fetched and the stage succeeded. No external web request was made. The worker now authorizes each source attempt and retry through a pipeline hook that propagates refusals; it also passes the supplied project ID into the decision. See FA-036 for unguarded redirect/robots and identity limitations.
- Windows / Node 24.15.0, `LIVE_MODEL` unset: research package `node ../../node_modules/typescript/bin/tsc -p tsconfig.json` exited 0, then `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 57 passed, 8.02s. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 36 passed, 6.36s, including fake-source kill-switch and retry checks; worker `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` exited 0. Targeted lint, documentation verification and diff check are recorded at the commit checkpoint. No real network was used.
- Next: authorize or constrain redirects and robots fetches at their actual boundary; establish trustworthy project identity; investigate started-run recovery/fencing and benchmark accounting. The genuine model-backed rehearsal at `98000b5` predates these changes, and full final-tree verification remains NOT RUN. Verdict remains NOT READY.

## 2026-11-01 — research redirect and robots policy boundary

- At base `d4045a4`, worker `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts -t 'redirect to a host denied' --maxWorkers=1 --minWorkers=1` exited 1: the real fetcher, given fake DNS and HTTP, followed an allowed source's redirect to a policy-denied host. No real network request occurred. The request guard now reaches the configured HTTP fetcher's robots and redirect requests and is rechecked after DNS; policy refusal cannot become an ordinary fetch retry. See FA-037 for the opt-in, DNS and identity limitations.
- Windows / Node 24.15.0, `LIVE_MODEL` unset: research `node ../../node_modules/typescript/bin/tsc -p tsconfig.json` exited 0, followed by `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exit 0, 60 passed, 5.33s. Worker `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 38 passed, 3.00s; worker `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` exited 0. Targeted ESLint on the eight changed TypeScript files exited 0 after correcting three initial lint errors in test string conversion and a type import. Provider and network ports were faked. Documentation gate and diff check are recorded at the commit checkpoint; commit reference is in Git history.
- Next: investigate trustworthy project identity and unbound authorities, started-run recovery/fencing, and complete pass-budget uncertainty accounting. Live end-to-end verification on this code and the final repository-wide gate remain NOT RUN. Verdict remains NOT READY.

## 2026-11-01 — reconcile run and stage project scope

- At base `e8f42cb`, an offline research regression with request product A and stage project B exited 1: a fake product-A kill switch activated after the first fake fetch, but a second fake fetch occurred and the stage succeeded. A separate agent regression exited 1: a mismatched request called its fake model once and succeeded. Both used the package's real executor and policy with fake ports. No external request was made. The executor now passes the request product to stage context; research and agent handlers fail conflicting scopes and inherit the run scope when the stage omits it. This is consistency, not authenticated project ownership; see FA-038.
- The first agent implementation returned `unresolved` for a generic pre-effect error; the worker suite exited 1 with 95 passing and one failing. Using a failed `StageOutcome` corrected it. Windows / Node 24.15.0 / `LIVE_MODEL` unset: worker `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 96 passed, 4.73s. Runtime `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 192 passed / 3 Docker tests skipped, 11.53s. Runtime TypeScript build and worker no-emit typecheck exited 0; an intermediate worker typecheck failed because the new integration fixture used a possibly undefined optional value, and passed after correction.
- With isolated `audit_recovery_20261031_v2` PostgreSQL on 55432, Redis on 56379, and `BUILDASAAS_INTEGRATION_TESTS=1`, worker `node ../../node_modules/vitest/vitest.mjs run src/agent-path.integration.test.ts -t 'conflicting run and stage project' --maxWorkers=1 --minWorkers=1` exited 0, one passed / six filtered, 5.10s. It persisted a failed run with zero fake model calls and no workspace directory. Targeted ESLint on seven changed TypeScript files exited 0. Documentation gate and diff check are recorded at the commit checkpoint; see Git history for the commit.
- Next: propagate product scope to non-model inner effects and determine trusted project ownership; investigate worker crash recovery/fencing and complete benchmark uncertainty accounting. The latest real-model rehearsal predates these changes; full final-tree verification remains NOT RUN. Verdict remains NOT READY.

## 2026-11-01 — project scope on agent effects

- At base `973783f`, two offline runtime regressions with product-scoped kill switches exposed omitted project context. A fake coder activated the switch, yet the fake workspace recorded a write; a fake build check activated the switch, yet acceptance ran and the test stage succeeded. The initial write fixture also lacked an unrelated sandbox permission, then a targeted rerun confirmed the write occurred before a later model denial. No real workspace, model or container was used. The agent-path authorization helper now includes its supplied project for every action; FA-039 records the limits.
- Windows / Node 24.15.0 / `LIVE_MODEL` unset: in `packages/runtime`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'project kill switch before' --maxWorkers=1 --minWorkers=1` exited 0, 3 passed / 109 filtered; after `node ../../node_modules/typescript/bin/tsc -p tsconfig.json` exited 0, the full `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 194 passed / 3 Docker tests skipped, 11.36s. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts src/research-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 96 passed, 5.90s; worker no-emit typecheck exited 0. The suite used fake ports.
- With isolated PostgreSQL `audit_recovery_20261031_v2`, Redis on 56379 and `BUILDASAAS_INTEGRATION_TESTS=1`, worker `node ../../node_modules/vitest/vitest.mjs run src/agent-path.integration.test.ts -t 'product switch stops acceptance' --maxWorkers=1 --minWorkers=1` exited 0, one passed / seven filtered, 4.94s. The real worker stored a failed run and made zero fake acceptance calls after a fake build check switched the product off. Targeted lint, documentation gate and diff check are recorded at the commit checkpoint; see Git history for the commit.
- Next: establish trusted project ownership and review other handler/mesh boundaries; investigate started-run recovery/fencing; complete benchmark accounting. The latest real-model demonstration predates this change, and full final-tree verification remains NOT RUN. Verdict remains NOT READY.

## 2026-11-01 — bind process-local session project

- At base `132723c`, separate offline agent and research tests changed `params.projectId` from A to B between stages without a run-level product. Both tests exited 1 because both stages succeeded. No real model or network was used. Agent and research caches now retain the first effective project, reject a later different explicit project and inherit the established value when later parameters omit it. The guard is process-local and not recovery or authentication; see FA-040.
- Windows / Node 24.15.0 / `LIVE_MODEL` unset: in `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts src/research-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 100 passed, 4.15s. Worker `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` exited 0 after an initial typecheck failed on two fake-model callbacks with the wrong signature; those fixtures were corrected and the suite rerun. Targeted ESLint on five worker files exited 0.
- With isolated PostgreSQL `audit_recovery_20261031_v2`, Redis on 56379 and `BUILDASAAS_INTEGRATION_TESTS=1`, worker `node ../../node_modules/vitest/vitest.mjs run src/agent-path.integration.test.ts -t 'unscoped run changes project' --maxWorkers=1 --minWorkers=1` exited 0, one passed / eight filtered, 4.66s. The real worker stored a failed run after one fake model call, without writing the fake code file. Documentation gate and diff check are recorded at the commit checkpoint; see Git history for the commit.
- Next: design durable, authenticated project ownership and worker fencing, audit mesh authority, and complete benchmark accounting. Cache eviction or restart loses the session guard; no exactly-once or full isolation claim is made. The latest real-model demo predates these changes and the final repository-wide gate remains NOT RUN. Verdict remains NOT READY.

## 2026-11-01 — stop agent continuation after lost replay state

- At base `61998b2`, worker `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'replayed plan if the in-memory plan was lost' --maxWorkers=1 --minWorkers=1` exited 1: a seeded already-applied plan was skipped, the new session ran fake code without the prior plan, and both stages succeeded. No real process was killed and no real model was used. The executor now carries replayed stage keys to handlers; an agent stage stops `unresolved` if its earlier replayed agent stage has no local session state. A retained same-worker session may continue. This is a fail-closed mitigation, not session recovery or worker fencing; see FA-041.
- Windows / Node 24.15.0 / `LIVE_MODEL` unset: runtime `node ../../node_modules/typescript/bin/tsc -p tsconfig.json` exited 0, then `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 194 passed / 3 Docker tests skipped, 9.68s. Worker `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts src/research-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 103 passed, 3.98s. Worker no-emit typecheck and targeted ESLint on five changed TypeScript files exited 0. Tests used fake ports.
- The first selected service-backed invocation exited 1 with a Vitest worker unexpectedly exiting before the selected test; nine tests were filtered, and this was not a pass. Both isolated service ports were reachable. Rerunning the selected test alone exited 0, one passed / nine filtered, 4.05s. With PostgreSQL `audit_recovery_20261031_v2`, Redis on 56379 and `BUILDASAAS_INTEGRATION_TESTS=1`, full worker `node ../../node_modules/vitest/vitest.mjs run src/agent-path.integration.test.ts --maxWorkers=1 --minWorkers=1` then exited 0, 10 passed, 4.77s. Its new case seeded an applied plan and observed `unresolved`, no fake model call and no workspace; it did not kill a worker. Documentation gate and diff check are recorded at the commit checkpoint; see Git history for the commit.
- Next: design durable session reconstruction and worker ownership/fencing; establish authenticated project scope; complete benchmark accounting. The latest real-model demo predates this change and full final-tree verification remains NOT RUN. Verdict remains NOT READY.

## 2026-11-01 — isolated executor process termination

- At base `30e6949`, a bounded service-backed fixture started a separate Node executor process against isolated PostgreSQL, waited until it entered a claimed fake effect, and terminated that child process. A fresh executor then redelivered the same request. The effect was not invoked again, the attempt returned `unresolved`, events included `stage.effect_stalled` and `run.deferred`, and the authoritative run remained `running` with no `run.finished`. This confirms a safe refusal in this window and confirms that an abandoned claim is not automatically resolved. It did not terminate a BullMQ worker or test queue lock expiry, process fencing, a real external effect or recovery after a completed stage.
- Windows / Node 24.15.0 / `LIVE_MODEL` unset, PostgreSQL `audit_recovery_20261031_v2` on 55432, Redis on 56379 and `BUILDASAAS_INTEGRATION_TESTS=1`: in `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/concurrency.integration.test.ts -t 'interrupted process claim' --maxWorkers=1 --minWorkers=1` exited 0, one passed / six filtered, 2.46s. Worker no-emit typecheck and targeted ESLint exited 0. The first `git diff --check` found an extra trailing blank line; it was removed before the commit checkpoint. `packages/runtime/src/effects.ts` commentary was corrected to describe the actual unresolved/deferred behavior rather than a failed run.
- Next: test a real BullMQ worker crash and stalled-job redelivery in isolated services; design safe durable recovery and ownership/fencing; establish authenticated project scope. The final-tree full verification and current-code live model demo remain NOT RUN; verdict remains NOT READY. See Git history for the commit.

## 2026-11-01 — isolated BullMQ worker crash and redelivery

- At base `bd56384`, a test started a separate real BullMQ worker process with the built `buildProcessor`, isolated PostgreSQL/Redis and a fake handler. After the handler entered a claimed effect, the test terminated only that child. A replacement worker waited for normal BullMQ lock expiry and processed the stalled job. The fake effect did not run again; PostgreSQL stayed `running`, and the timeline contained `run.started`, `run.started`, `stage.effect_stalled`, `run.deferred`. The resolver-free queue engine reported `succeeded` for completed delivery; the API and orchestrator entry points configure a database resolver, so this test does not establish that their status endpoints misreport. This demonstrates an unresolved abandoned run, not automatic recovery or exactly-once effects.
- Windows / Node 24.15.0 / `LIVE_MODEL` unset; PostgreSQL `audit_recovery_20261031_v2` on 55432, Redis on 56379 and `BUILDASAAS_INTEGRATION_TESTS=1`: worker TypeScript build `node ../../node_modules/typescript/bin/tsc -p tsconfig.json` exited 0. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/concurrency.integration.test.ts -t 'BullMQ worker process is terminated' --maxWorkers=1 --minWorkers=1` exited 0, one passed / seven filtered, 68.42s including 65.61s in the test. An earlier equivalent test with an inline processor also exited 0 in 64.86s. No model, sandbox or real external effect ran. The queue's normal lock timing accounts for most of the resource cost.
- A first read-only diagnostic command exited 1 due to a quoting error; the corrected read-only database query exited 0 for `run-worker-crash-1793516376857`, status `running`, with the four event types above. The test preserves its isolated queue and database records. Targeted lint, documentation gate and diff check are recorded at the commit checkpoint; see Git history for the commit. Next: develop durable ownership/fencing and a safe operator recovery path, establish trusted project identity, and complete benchmark accounting. Verdict remains NOT READY; the final repository gate and current-code live demo remain NOT RUN.

## 2026-11-01 — model-backed rehearsal after policy and replay changes

- The separate local rehearsal clone was fast-forwarded from `98000b5` to code commit `883a14a7352b992635731107adbf0a1a2d348b79` without removing its untracked experiments. Windows / Node 24.15.0, reused cached dependencies, isolated PostgreSQL `audit_clean_20261031` on 55432 and Redis on 56381. `corepack pnpm exec turbo run build --filter=@buildasaas/api --filter=@buildasaas/worker --concurrency=2` exited 0, 20 tasks successful / eight cached, 25.948s. This was not a fresh GitHub clone or uncached installation.
- A new exclusive rehearsal script and output directory were created from the previously reviewed fixture, with a fresh run ID and port 18943. `node .audit-current-tree-20261101.mjs`, using the supplied key via environment and the configured $0.02 estimated cap per route, exited 0. Run `audit-current-tree-20261101-7203d951` reached `succeeded` through the API, PostgreSQL, Redis/BullMQ and worker, with four successful stages and three actual model-usage events. The workspace was manually seeded. The generated addition function passed a separate seven-case check in a read-only network-disabled container and the original workspace-test hash matched.
- DeepSeek V4.1 Flash reported 1,184 input / 1,013 output tokens and an estimated $0.0015708 over planning and coding; Beam reported 596 input / 365 output and an estimated $0.0006168 for review. These are configured gateway estimates, not provider invoices, and the estimate caps are not hard billing guarantees. A read-only database check exited 0: four effect rows were applied and `PostgresEventLog.verify()` returned valid. This does not prove exactly-once effects.
- Evidence is under `evidence/demo-2026-11-01-current/`, including the exact script, run and event snapshots, generated file, independent-check output, service log and durable verification. All copied files were scanned for the actual model key before the new evidence directory was created; it was not found. The script contains a deliberately disposable fixture token. This is one small successful task; the built-in check and acceptance share a test, and the external post-run check is distinct.
- Next: durable worker ownership/fencing and a safe operator recovery path; authenticated project identity and remaining handler/mesh policy; complete benchmark accounting and final full-suite verification. The requested audit, clean GitHub reproduction and benchmark comparison remain incomplete. Verdict remains NOT READY.

## 2026-11-01 — bind deployment approvals to the operation

- At base `685e011`, two offline deployment regressions failed with a simulated provider: a broad approval for one project/release authorized a different project and digest, and a caller changed the release digest while approval was pending and the provider received the changed value. No real deployment was made. The approval operation now includes a readable target and artifact summary and a fingerprint of the complete canonical action; deployment requests are snapshotted before asynchronous work. Existing broad approvals require fresh review. FA-042 records remaining UI, revocation and policy-timing limitations.
- Windows / Node 24.15.0 / `LIVE_MODEL` and `DATABASE_URL` unset: deployment `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 89 passed / 10 integration tests skipped, 6.02s. Deployment TypeScript build exited 0. The initial worker `src/release.test.ts src/approval-covers.test.ts` run exited 1 because one test expected the old operation string; after updating that assertion it exited 0, 15 passed, 2.37s. Worker no-emit and deployment no-emit typechecks exited 0. Targeted ESLint on six changed TypeScript files exited 0.
- With isolated PostgreSQL `audit_recovery_20261031_v2` on 55432, deployment `node ../../node_modules/vitest/vitest.mjs run src/deployment.integration.test.ts -t 'approval names a different release digest' --maxWorkers=1 --minWorkers=1` exited 0, one passed / seven filtered, 2.24s. The database stored a blocked record and the simulated provider saw no deployment. The strengthened mutation regression also exited 0, one passed / 47 filtered, 2.41s. This does not verify an actual approval UI or provider. Documentation gate and diff check exited 0; see Git history for the commit. Next: check the deployment policy immediately before provider effects, then return to worker recovery/fencing and trusted project identity. Verdict remains NOT READY.

## 2026-11-01 — recheck deployment authority before submission

- At base `a222738`, deployment `node ../../node_modules/vitest/vitest.mjs run src/service.test.ts -t 'before submission' --maxWorkers=1 --minWorkers=1` exited 1: two fake-provider regressions showed a newly active kill switch and revoked approval still allowed a provider call. No real deployment occurred. Before submission, the service now refreshes approval, environment authority and provenance trust, then checks policy again; refusal is recorded without invoking the provider. FA-043 records the remaining timing limitations.
- Windows / Node 24.15.0 / `LIVE_MODEL` and `DATABASE_URL` unset: deployment `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 94 passed / 11 integration tests skipped, 10.72s; a separately added rollback regression exited 0, one passed / 53 filtered, 1.51s. Deployment TypeScript build exited 0. Worker `node ../../node_modules/vitest/vitest.mjs run src/release.test.ts src/approval-covers.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 15 passed, 2.27s, and worker no-emit typecheck exited 0. All provider calls used simulation.
- With isolated PostgreSQL `audit_recovery_20261031_v2` on 55432, deployment `node ../../node_modules/vitest/vitest.mjs run src/deployment.integration.test.ts -t 'policy stops a deployment before provider submission' --maxWorkers=1 --minWorkers=1` exited 0, one passed / eight filtered, 2.70s. It persisted a rejected record and made zero simulated provider calls. Targeted ESLint, documentation gate and diff check are recorded at the commit checkpoint; see Git history for the commit. Next: return to worker recovery/fencing and authenticated project identity; no production deployment was run. Verdict remains NOT READY.

## 2026-11-01 — fail closed when an effect claim is missing

- At base `8b162bf`, with isolated PostgreSQL, worker `node ../../node_modules/vitest/vitest.mjs run src/effect-integrity.integration.test.ts -t 'claimed effect row disappears' --maxWorkers=1 --minWorkers=1` exited 1: a controlled release of the current fake effect's claim caused a zero-row completion, but the run reported `succeeded`. This was an injected unsafe release, not a demonstrated natural production race. PostgreSQL completion now checks that one claim exists and preserves the first completion detail; the in-memory ledger also rejects completion without a claim. FA-044 records the remaining lack of fencing.
- Windows / Node 24.15.0 / `LIVE_MODEL` unset, isolated PostgreSQL `audit_recovery_20261031_v2` on 55432: worker `node ../../node_modules/vitest/vitest.mjs run src/effect-integrity.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 5 passed, 2.39s; memory `node ../../node_modules/vitest/vitest.mjs run src/effect-ledger.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 5 passed, 1.57s. Runtime `src/idempotency.test.ts` exited 0, 8 passed, 2.15s. Memory and runtime TypeScript builds and worker no-emit typecheck exited 0.
- With database configuration unset, full offline runtime `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 195 passed / 3 Docker tests skipped, 11.90s; full offline memory suite exited 0, 77 passed / 43 database tests skipped, 19.88s. The separately run database suites above are the only service-backed evidence for this change. Targeted lint, documentation gate and diff check are recorded at the commit checkpoint. Next: durable ownership/fencing and recovery, authenticated project identity, and benchmark accounting; full final-tree verification and a demo on these code changes remain NOT RUN. Verdict remains NOT READY.

## 2026-11-01 — effect claim owner tokens

- Continuing the interrupted work from `COMMAND_CODE_HANDOFF.md` at base `f09d3a2`, uncommitted working tree; no commit, push, deployment or publication was made. `PostgresEffectLedger.claim` now records a per-attempt `owner_token` (migration `0019_effect_claim_owner`, nullable so historical rows stay unowned), and `complete`/`release` require the matching token. `RunExecutor` generates a `randomUUID()` owner for each stage attempt, and `InMemoryEffectLedger` enforces the same rules.
- This closes the reproduced stale-owner race: an earlier attempt can no longer complete or delete a claim a later attempt recreated. It fences **ledger mutations between attempts only** — it is not a lease, does not fence an external side effect that already ran, and provides no recovery for stalled claims. Rows with a null token remain stalled and cannot be completed or released. Mixed-version rollout is unsafe: an old worker's `complete` ignores the token and could finish a newer worker's claim, so old workers must be drained before the new build (recorded in `docs/DATA-MODEL.md` §2 and FA-044).
- Working-tree hygiene: four tracked files (`migrations.ts`, `reconcile.integration.test.ts`, `executor.test.ts`, `sandbox-handler.test.ts`) and `docs/DATA-MODEL.md` carried CRLF endings against `.editorconfig`'s `end_of_line = lf`; they were normalized to LF without changing content. The reported diff fell from 3,141 changed lines to a few hundred lines of semantic change.
- Windows / Node 24.15.0. No-emit typechecks and emit builds of `packages/memory`, `packages/runtime` and `apps/worker` each exited 0, built in dependency order. Offline: memory full suite exit 0, 77 passed / 47 database tests skipped; runtime full suite exit 0, 196 passed / 3 Docker tests skipped; worker full suite exit 0, 167 passed / 36 service tests skipped. Runtime `src/idempotency.test.ts`, after adding an empty-owner/applied-release regression, exited 0 with 10 passed. Targeted ESLint on the 12 changed TypeScript files and `node scripts/verify-docs.mjs` exited 0; `git diff --check` exited 0.
- Service-backed, using the already-running isolated PostgreSQL `audit_recovery_20261031_v2` on 55432 and Redis on 56379 with `BUILDASAAS_INTEGRATION_TESTS=1` (no container was started or stopped): memory `effect-ledger.integration.test.ts` + `reconcile.integration.test.ts` exited 0, 16 passed, including the stale-complete/stale-release, historical-unowned-row and empty-owner cases; worker `effect-integrity.integration.test.ts` + `agent-path.integration.test.ts` exited 0, 16 passed, including the released-and-recreated-claim race; worker `concurrency.integration.test.ts` + `boot.integration.test.ts` exited 0, 12 passed, including the 61.88s terminated BullMQ worker case. The effect bodies in these suites are fixtures; PostgreSQL was real, but no external side effect was invoked. The worker ledger suite was re-run after the rebuild, 6 passed.
- Not run: full repository `pnpm verify` (it includes the roughly ten-minute benchmark self-test), `pnpm verify:db` for every gated suite, a live model run, and a clean-clone rehearsal. Prettier `--check` flags 12 files, including files untouched here; Prettier is not part of `pnpm verify` and reformatting the tree was out of scope.
- Next: implement a real lease/fencing or operator recovery path for stalled and unowned claims; record rollout ordering for mixed-version workers; and run the full final-tree gate. Verdict remains NOT READY.

## 2026-11-01 — full-tree verification and remaining flakes

- Base `f09d3a2`, uncommitted working tree; no commit, push, deployment or publication was made. `turbo run build typecheck --force --concurrency=1` exited 0, 54/54 tasks, 0 cached, 1m18s. A clean copy (source only, 7.3 MB) installed with `pnpm install --frozen-lockfile --offline` in a short temp path — 297 packages reused, 0 downloaded, 6.3s — then the same build/typecheck exited 0, 54/54 / 0 cached / 1m42s. Memory passed 125 tests and runtime 197 passed / 3 Docker-gated skipped in that clean copy.
- The one-process full test gate (`turbo run test --force --concurrency=1`) completed 48 of 49 tasks. All 26 packages other than worker passed, including the benchmark's 313 tests / 8 skipped (self-test 764s, duration 771s). The worker's Vitest worker process then exited unexpectedly after 23 of 24 files (199 of 203 tests) with only 0.86 GB free of 7.7 GB physical memory. This was an infrastructure/OOM crash, not an assertion; the same worker task re-run alone through Turbo exited 0 with 24 files / 203 tests. The host's memory pressure is the residual constraint on a single-process gate.
- Fixed while covering the gate, each with evidence: FA-045 (`maintain()` now writes only rows it changed, with an in-memory save-count regression); FA-046 (`verify:db` set `REDIS_INTEGRATION` only for its child, so it reported the Redis suites it had enabled as GATED OFF and could not fail a zero-pass one — it now sets the variable on its own process too); a stale orchestrator fixture returning `usage: {}` that the stricter usage accounting rejects; the remediation integration approval still naming the old plain-text rollback operation (FA-042 follow-up — it now computes `approvalOperation('rollback', …)`); the model-gateway SSRF test's 500 ms guard margin (now 3 s, 15 s test bound); a postgres similarity fixture whose identical one-hot vector fell out of the global top-10 after repeated runs (now uniquely perturbed); and BullMQ lock/stall timings exposed on `WorkerOptions` so the crash-recovery test recovers in ~21–31 s instead of ~62 s.
- Memory and worker now run their files sequentially with a 20 s integration timeout (`packages/memory/vitest.config.ts`, `apps/worker/vitest.config.ts`). Focused suites with explicit `--maxWorkers=1 --minWorkers=1`, and `node scripts/verify-db.mjs` with `DATABASE_URL`/`REDIS_URL` on the isolated services: **PASS**, 25 gated suites across 7 packages RAN (the breaker and redis suites now included), 3 named GATED OFF (two need `SANDBOX_DOCKER=1`, one needs `DEPLOYMENT_DOCKER=1`). `corepack pnpm lint` exited 0; `node scripts/verify-docs.mjs` reported OK; `git diff --check` exited 0.
- The three Docker-gated suites `verify:db` names were then run manually and passed: `SANDBOX_DOCKER=1` sandbox `docker.integration.test.ts` 5 passed / 1 disabled-gate marker skipped, `SANDBOX_DOCKER=1` runtime `agent-path-sandbox.integration.test.ts` 3 passed, and `DEPLOYMENT_DOCKER=1` deployment `docker-compose.integration.test.ts` 3 passed — all exit 0. The benchmark acceptance-image suite was also built and run: its stale whole-file fixtures failed 3 of 8 against the live executor's search/replace contract (FA-047); after updating them to `edits`, it passed 8/8 in 35.99s against the real runner and image. Not run: a live-model call (needs a supplied key and approval to spend) and a second clean clone of a committed tree. The working tree's semantic changes are the effect-ledger owner tokens, the maintenance write narrowing, and the test/config corrections above.
- `corepack pnpm verify:live` exited 0: 9 checks, the live-environment preflight reported every variable absent (no value rendered), a live run was refused for the missing route, and configurations A and C plus the calibration task ran end to end against the injected fake model with no network request. This proves the wiring above the image; it is not a model call.
- The live-model rehearsal was initially declined, then authorized and executed in the following review section: that entry records a succeeded live run, and its artifacts were re-checked — `run.json` status `succeeded`, four of four `stage_effect` rows applied and owner-token-owned, and `independent-check.txt` reporting the separate addition cases passed. The free `verify:live` wiring check remains the no-spend evidence.

## 2026-11-01 — review of handoff and user-authorized live run

- Reviewed the uncommitted `final-audit` work at HEAD `f09d3a2b5173896b6dda657e89ea910b252a9b8d`, including effect ownership, memory maintenance, workflow timing, verification gate and handoff. Preserved the other agent's changes. Tracked diff SHA-256 excluding this progress file, captured before this entry: `0be40868c206443cf85e415a6b9408e76870cf89ee7ea40cd2f8adc83de1cb0d`; it does not include untracked files. The other agent's documented full-suite worker process crash was followed by a successful isolated worker rerun, not a complete single-command all-green gate.
- User explicitly requested a live model run. Windows / Node 24.15.0, fresh isolated database `audit_review_20261101_01` on audit PostgreSQL 55432 and new Redis container `buildasaas-live-review-redis-20261101` on 56383; API on 18945. The existing audit services and queues were not stopped. `corepack pnpm exec turbo run build --filter=@buildasaas/api --filter=@buildasaas/worker --concurrency=2` exited 0, 20 tasks / 20 cache hits. With the user-supplied key passed through a temporary process environment, `node .audit-review-live-20261101-01.mjs` exited 0. Run `audit-review-live-20261101-87517538` submitted through the actual API, queue and worker reached `succeeded`. DeepSeek V4.1 Flash performed planning and coding; Reflection Beam reviewed. The manually seeded addition task produced a code change; a separate read-only, network-disabled Docker check passed its independent addition cases. Workspace test hash matched its original fixture.
- Three actual model usage records: DeepSeek 1,068 input / 911 output tokens, gateway estimate $0.0014136; Beam 584 input / 173 output, gateway estimate $0.0003828. The reviewer route was configured with the same price schedule although its model name advertises free: these figures are gateway estimates, not provider invoices, and the configured estimated cap is not a hard provider billing limit. The independent check and model evidence are in `.audit-review-live-20261101-01/`; the harness is `.audit-review-live-20261101-01.mjs`. A credential scan of all nine output files found no supplied key. Database query confirmed the run succeeded and four of four effect rows were applied with owner tokens; `PostgresEventLog.verify()` returned `{valid:true,brokenAtSeq:null}`. An initial read-only SQL query used a nonexistent `run_id` column in `run` and failed; rerunning with `id` succeeded.
- Focused service tests on `audit_recovery_20261031_v2`, `BUILDASAAS_INTEGRATION_TESTS=1`: memory `node ../../node_modules/vitest/vitest.mjs run src/effect-ledger.integration.test.ts src/reconcile.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 16 passed; worker `node ../../node_modules/vitest/vitest.mjs run src/effect-integrity.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 6 passed. Initial sandboxed attempts exited 1 before test collection because esbuild could not read an ancestor directory; reruns with appropriate filesystem access passed. These tests use fixture effects and do not establish external fencing.
- Review limitations: the token prevents stale owners from altering the newer ledger claim but cannot prevent already-running external actions, automatically recover stalled claims, or make old/new workers safe to mix. FA-045 correctly discloses that maintenance can still overwrite concurrent feedback when the same row is modified by the sweep. FA-044's earlier residual paragraph predates the immediately following ownership update; historical unowned *pending* rows remain stalled, while applied rows retain their replay status. The full request, meaningful benchmark comparison and reproducible clean committed-tree demo remain unfinished; verdict NOT READY.
- Next: design and verify an operator-safe stalled-run recovery/fencing procedure; address the remaining same-row maintenance concurrency race; run final checks and a clean committed-tree demonstration before judging readiness. The dedicated Redis container and database remain for evidence; remove only after deciding the evidence is no longer needed.

## 2026-11-01 — per-package test matrix (complete test coverage)

- The single-process `turbo run test --force --concurrency=1` could not finish on this 7.7 GB host: after the ~13-minute benchmark a Vitest worker exited unexpectedly with only 0.86 GB free (worker once, deployment once). Those were OOM/infrastructure exits, not failed assertions; each affected suite passed alone. This is why the earlier row says the worker rerun was isolated rather than a single-command gate.
- Every workspace test task was then run directly with `NODE_ENV=test` and `vitest run --maxWorkers=1 --minWorkers=1`, against the isolated PostgreSQL/Redis where gated. All **27 packages exited 0**: agent-runtime 89, api 23, approvals 13, architecture 9, benchmark 313 (8 skipped, 23/24 files, 1057.78s), concepts 17, contracts 11, control-ui 21, deployment 104 (3 skipped), evaluation 13, growth 6, implementation 8, memory 125, model-gateway 128, observability 26, operations 29, orchestrator 41, pipeline 5, policy 23, research 60, runtime 197 (3 skipped), sandbox 39 (5 skipped), shared-types 2, spec 11, verification 7, worker 203, workflow 15 (7 skipped). **Total: 1,538 passed / 26 skipped.**
- Harness artifact: this shell exports `NODE_ENV=production`, which makes the control UI's React tests fail with `act(...) is not supported in production builds` (21 failures). With `NODE_ENV=test` the suite passes 21/21. The matrix uses `NODE_ENV=test`; this is a tool-environment issue, not a repository defect.
- Cross-checks on the same tree remain green: build/typecheck 54/54 uncached (working tree and clean offline copy), `verify:db` 25 gated suites RAN across 7 packages, Docker-gated sandbox/agent-path/deployment suites 5/3/3, acceptance image 8/8, `verify:live` 9 checks, lint, docs and `git diff --check`. The owner-token change is verified across every available tier. The overall audit verdict remains **NOT READY for deployment** for the reasons in the review entry above (no external fencing, no stalled-claim recovery, no committed-tree demo/benchmark comparison), not for lack of test coverage.

## 2026-11-01 — foreground verification digest

- Re-ran the substantive gates in the foreground so the evidence is in the command transcript, not only background task logs. `corepack pnpm exec turbo run build typecheck --force --concurrency=1` exited 0: **54/54 tasks, 0 cached, 2m05s**. `corepack pnpm lint` exited 0.
- The foreground per-package matrix (`NODE_ENV=test`, `vitest run --maxWorkers=1 --minWorkers=1`, isolated services) exited 0 across **26/26 packages, 1,225 passed / 18 skipped**: agent-runtime 89, api 23, approvals 13, architecture 9, concepts 17, contracts 11, control-ui 21, deployment 104 (3 skipped), evaluation 13, growth 6, implementation 8, memory 125, model-gateway 128, observability 26, operations 29, orchestrator 41, pipeline 5, policy 23, research 60, runtime 197 (3 skipped), sandbox 39 (5 skipped), shared-types 2, spec 11, verification 7, worker 203, workflow 15 (7 skipped).
- The benchmark suite was run in foreground chunks because each corpus self-test case takes ~375s: case 1 376.6s pass, case 2 374.3s pass, case 3 6ms pass, and the remaining 22 files **310 passed / 8 skipped** (28.17s). Benchmark total **313 passed / 8 skipped**. Combined matrix: **27/27 packages, 1,538 passed / 26 skipped**.
- Two robustness fixes were needed during the foreground rerun. (1) The postgres similarity fixture failed once with `expected undefined to be defined`: its one-hot vector with a tiny perturbation is a near-duplicate of vectors earlier runs left behind, and an approximate top-10 can crowd the new row out. It now uses a fresh random 1536-dim direction; the full memory suite passed 125/125. (2) `pnpm lint` failed on the concurrent review's untracked live-run `.mjs` harness and generated run workspaces; `eslint.config.js` now excludes `.audit-*/**` and `.audit-*.mjs`, the same treatment already given to `benchmark/.out/**` and benchmark task material. Lint then exited 0.
- This is the complete test evidence for the current tree. The single-command gate remains memory-bound on this host, so the 27 suites are evidenced as one foreground matrix plus three foreground benchmark chunks. A consolidated, checked-in record of the commands and results is in `docs/final-audit/VERIFICATION-2026-11-01.md`. The audit verdict remains NOT READY for the deployment-scope reasons above.
- **Completion criterion agreed with the user on 2026-11-01:** the owner-token change, its full 27-package green test matrix and the verified live-run evidence are the deliverable. The deployment-readiness gaps (external fencing, stalled-claim recovery, mixed-version rollout, committed-tree demo, benchmark comparison) remain open by agreement and are not part of this goal.

## 2026-11-01 — FA-048/FA-049 verified, committed, rehearsed from the commit

- Continued the interrupted work at base `f09d3a2` and preserved every uncommitted change: no reset, no
  clean, no force-push, no sibling checkout touched. One local commit exists — `8daf142`
  (`fix: harden effect ownership and recovery safeguards`, 52 files, +2254/−131) — and **nothing was
  pushed, deployed or published**. That commit was created at 21:47:57 by a second session working the
  same handoff in this checkout while this reviewer was running the per-package matrix; `git status` was
  clean afterwards and its tree is byte-identical to the tree that produced the results below (verified
  by `git diff` being empty before every subsequent step). This reviewer did not create a second commit;
  the documentation updates in this entry are left uncommitted, as the plan orders commit → demo → docs.
- Review of the diff: no half-applied edit, no duplicated documentation block, no conflict marker and no
  added `describe.skip`/`it.skip`. One real wart was found and fixed: `apps/api/src/app.test.ts:185` had
  a mojibake apostrophe (`gateâ€™s`) from the earlier edit, restored to `gate’s`; the only remaining diff
  in that file is the recovery-route coverage. A pre-existing mojibake in `scripts/smoke-handlers.mjs:3`
  (`API â†’ queue`) was left alone — that file is untouched by this work and the plan scopes repairs to
  the diff.
- Windows 11 / Node 24.15.0 / pnpm 12.6.0, `NODE_ENV=test`, `NODE_OPTIONS=--max-old-space-size=768` for
  Vitest (ESLint ran with the default heap), isolated PostgreSQL `audit_recovery_20261031_v2` on 55432
  and Redis on 56379, `BUILDASAAS_INTEGRATION_TESTS=1`, one package at a time with
  `--maxWorkers=1 --minWorkers=1`. The host had ~0.6 GB free RAM for most of the run.
- Targeted, and each **fails before its fix** as required: memory `governor.test.ts`,
  `knowledge-scope.integration.test.ts`, `effect-ledger.integration.test.ts`, `run-store.test.ts`,
  `recovery.integration.test.ts` — 52 passed (19 + 33), exit 0. With `MemoryGovernor.maintain()` reverted to the
  pre-FA-045 whole-row `saveItem`, the two interleave regressions failed
  (`expected +0 to be close to 0.6`, in-memory and PostgreSQL, 2 failed / 22 passed, exit 1); restored,
  green. Worker `drain.test.ts` + `drain.integration.test.ts` — 13 passed, exit 0; with the FA-049 refusal
  neutralised, 7 failed (including all 3 real PostgreSQL+Redis cases) / 6 passed, exit 1; restored, green.
  API `app.test.ts` — 24 passed, then 29 for the whole package, exit 0.
- Full gates, all exit 0: `corepack pnpm exec turbo run build typecheck --force --concurrency=1`
  **54/54 tasks, 0 cached**, 1m20s; `corepack pnpm lint`; `node scripts/verify-docs.mjs` (OK);
  `git diff --check`. Per-package matrix (`vitest run --maxWorkers=1 --minWorkers=1`, services where
  gated) **27/27 packages exit 0 — 1,573 passed / 26 skipped**: agent-runtime 89, api 29, approvals 13,
  architecture 9, benchmark 313 (+8 skipped, 718.2 s), concepts 17, contracts 11, control-ui 21,
  deployment 104 (+3), evaluation 13, growth 6, implementation 8, memory 141, model-gateway 128,
  observability 26, operations 29, orchestrator 41, pipeline 5, policy 23, research 60, runtime 197 (+3),
  sandbox 39 (+5), shared-types 2, spec 11, verification 7, worker 216, workflow 15 (+7).
- The 26 skipped tests were then removed, not left as skips: `packages/workflow` re-ran with
  `REDIS_INTEGRATION=1` and passed **22/22** (the 5 `redis.integration.test.ts` and 2
  `breaker.integration.test.ts` cases; the matrix had set `REDIS_URL` but not that suite's own variable),
  and the 11 Docker-gated cases passed in the three manual runs above plus the acceptance image's 8/8.
- `node scripts/verify-db.mjs` exited 0: **27 gated suites across 7 packages, 24 RAN, 3 named GATED OFF**
  (two need `SANDBOX_DOCKER=1`, one needs `DEPLOYMENT_DOCKER=1`) — the new `recovery.integration.test.ts`
  (8) and `drain.integration.test.ts` (3) RAN. Those three were then run manually and passed:
  `SANDBOX_DOCKER=1` sandbox `docker.integration.test.ts` 5 passed / 1 gate marker skipped, `SANDBOX_DOCKER=1`
  runtime `agent-path-sandbox.integration.test.ts` 3 passed, `DEPLOYMENT_DOCKER=1` deployment
  `docker-compose.integration.test.ts` 3 passed. `LIVE_ACCEPTANCE_DOCKER=1` benchmark
  `acceptance-image.integration.test.ts` passed **8/8** (85.15 s); the first attempt exited 1 on one case
  with `sandbox timed out and Docker cleanup did not finish` while the host had 217 MB free and a stray
  compose container from the deployment suite was still up — after removing that container the retry
  passed, so this is recorded as host load, not a repository defect. `corepack pnpm verify:live` exited 0
  with 9 checks against the injected fake model and no network request.
- Local commit → rehearsal: `git archive 8daf142` extracted to
  `C:\Users\abort\AppData\Local\Temp\ba-demo\tree` (the commit, never the dirty tree),
  `corepack pnpm install --frozen-lockfile --offline` exit 0 in 6.5 s, then
  `turbo run build typecheck --force --concurrency=1` exit 0 **54/54, 0 cached**. On a fresh database
  `audit_demo_20261101_fake` and a fresh Redis (`buildasaas-demo-redis-20261101`, 56395, both removed
  afterwards): `node scripts/serve.mjs --smoke` exited 0 — run `run-5f01ece1-6196-47b3-b2bf-890431d8f270`
  `succeeded`, 3 events, the worker logging `drain check passed on 'buildasaas-workflow' at epoch
  0019_effect_claim_owner (previously 'unrecorded')`. Then a **fake-model** run through the same real API
  → BullMQ queue → real worker, with the stage calling the real `DefaultModelGateway` + `OpenAiAdapter`
  through an injected deterministic transport: `run-fe1fe7a1-9674-4e52-839e-7dd5c7d8a047` `succeeded`,
  6 events, 3 `model.usage`, one applied `stage_effect` row carrying an `owner_token`, event chain valid.
  **No provider was called.** Evidence: `docs/final-audit/evidence/demo-2026-11-01-fake-model/`.
- Offline benchmark comparison on the committed tree: `node benchmark/dist/cli.js self-test` exit 0,
  **54 checks**; `run --split test --config A|B|C --executor synthetic --confirm-test` exit 0 (144 runs
  each) and `compare` A→B, B→C, A→C exit 0. `taskSuccess` A 0.431, B 0.604, C 0.931; A→C +50.0 pp
  (bootstrap 95% [+39.6, +60.4], ratio 2.16, sign test p = 0.0000), B→C +32.6 pp, A→B +17.4 pp. A re-run
  of configuration A produced a byte-identical results file. The synthetic executor is the harness's
  modelled stand-in ("a modelled result, not a scored one"), so this measures the harness and its
  statistics, **not a model**. A live A/B/C comparison needs `LIVE_MODEL=1`, keys and an approved
  per-route spend cap; none was approved, so none was run. Evidence:
  `docs/final-audit/evidence/benchmark-2026-11-01-offline/`.
- Verdict: **NOT READY**, unchanged in kind and now backed by the evidence above. The work proves the
  new recovery and drain paths and the running system on the committed tree; it does not provide external
  fencing or exactly-once effects, does not make old and new workers safe to run together, does not
  recover an effect whose outcome is unknown, and has no live-model comparison or live-run evidence in
  this session.
- Residual environment risk: this host ran with ~0.6 GB free RAM and a second session active in the same
  checkout; a single-process 27-package gate remains memory-bound, and one Docker-gated suite timed out
  once under that pressure before passing on retry.

## 2026-11-01 — failure matrix executed: seven rows run, cancellation recorded as a gap

- Plan: the written plan kept in the user's plans directory (failure matrix, 2026-11-01). Base: branch
  `final-audit`, code commit `8daf142`, docs commit `b4884e3`, dirty working tree preserved. **No commit,
  no push, no deployment**: every change below is uncommitted, for the user to commit. **No production
  code was changed** — the eight rows were reachable at existing seams, so the deliverable is test
  coverage plus an honest gap, not a repair. No network request, no provider call, no credential read.
- The seam every model row uses: the **real** `DefaultModelGateway` and `OpenAiAdapter` with only the
  transport faked, wired into the real `RunExecutor`, the real agent-path handler wiring and real
  PostgreSQL (`PostgresRunStore`, `PostgresEffectLedger`, `PostgresEventLog`). So a 5xx travels the
  gateway's own retry policy, a timeout its own classification, and a cap its own reservation, before the
  executor classifies the stage. The workspace is a real directory under a temporary root, so "nothing
  was written" is a statement about the filesystem.
- Windows 11 / Node 24.15.0 / pnpm 12.6.0, `NODE_ENV=test`, `NODE_OPTIONS=--max-old-space-size=768`,
  one package at a time, `--maxWorkers=1 --minWorkers=1`, isolated PostgreSQL
  `audit_recovery_20261031_v2` on 55432 and Redis on 56379, `BUILDASAAS_INTEGRATION_TESTS=1`.
- Commands and results, all **exit 0** (raw stdout/stderr in
  `docs/final-audit/evidence/failure-matrix-2026-11-01/`, whose README states each row and its scope):
  worker `node ../../node_modules/vitest/vitest.mjs run src/failure-matrix.integration.test.ts
  --maxWorkers=1 --minWorkers=1` **9 passed**, 2.77 s; worker `src/effect-integrity.integration.test.ts`
  **8 passed** (6 pre-existing + 2 new), 2.05 s; worker `src/research-path.test.ts` **44 passed**
  (42 + 2), 1.98 s; and the whole worker package `run --maxWorkers=1 --minWorkers=1` **27 files / 229
  tests passed**, 61.20 s, with both services and the opt-in set, so this package's gated suites ran
  rather than skipped. The first, second and fourth runs were repeated as the last edit to each file
  landed (a lint fix and a comment). Worker `tsc -p tsconfig.json --noEmit` exited 0.
- Rows **executed**: model API failure (5xx retried three times; dropped connection retried three times;
  both end `unresolved` with no `stage.succeeded` and the `stage_effect` claim retained — the handlers do
  not attest retry-safety, so nothing is released for a blind retry; research path fails the stage naming
  the provider error after 6 attempts over 2 documents instead of reporting an empty market); model
  timeout (exactly one attempt — a timeout is a failed step, not a flake — `unresolved` on the agent path,
  `failed` naming the timeout on the research path); malformed model output (a candidate whose second
  file entry has no content writes **nothing at all**, including the well-formed first entry, and a
  reviewer reply with no `accepted` field fails the run; a seeded file in the same workspace proves the
  path is the run's own); budget exhaustion (a route whose cap is already spent refuses before the
  adapter, zero provider calls, spend unchanged at the cap, `unresolved`; a coder route that cannot cover
  another reply stops the path before the call, `failed`); PostgreSQL outage (a pool that refuses queries
  mid-stage leaves the run `running` with **only** `run.started` in the timeline, an unapplied claim, the
  run in the recovery worklist, and a redelivery reporting `stage.effect_stalled` + `run.deferred` without
  re-running the body; an outage on the terminal write alone leaves the applied effect and
  `stage.succeeded` durable but no `run.finished`; an operator's attested resolution is the only closure
  and leaves the claim untouched); sandbox startup failure (a runner that throws before the command
  starts: `unresolved`, no check reported as passed, zero commands counted as run, claim retained);
  revision-limit exhaustion (checks fail on every attempt, the `agent_path.revision_exhausted` handoff is
  raised with its operation text, the run ends `unresolved` with its claim retained even when the
  handoff is acknowledged).
- Row **blocked — cancellation**: no path exists. `canceled` is a declared status with no producer, the
  `run` table's CHECK constraint omits it, the API has 17 routes and none cancels, no caller-supplied
  abort reaches an executor or provider call, and the worker's signal handler stops the process rather
  than a run. The searches, their output and the smallest safe design are in
  `docs/final-audit/evidence/failure-matrix-2026-11-01/05-cancellation-gap.txt`. Nothing was
  half-implemented to make the row read as covered.
- The new assertions are not vacuous: one expectation was flipped on purpose and the suite reported the
  real value (`expected 3 to be 1`, exit 1), then it was reverted — recorded in
  `docs/final-audit/evidence/failure-matrix-2026-11-01/06-test-can-fail.txt`. During the run one new
  research test initially failed for a real reason of its own: the stage was `denied` because the fixture
  policy omitted `read`, so the transport was never reached; the fixture policy was corrected to
  `read,web_fetch,model_call` rather than the assertion being weakened.
- Files changed, all uncommitted: `apps/worker/src/failure-matrix.integration.test.ts` (new, 9 tests),
  `apps/worker/src/effect-integrity.integration.test.ts` (+2 outage cases, +1 local pool type alias),
  `apps/worker/src/research-path.test.ts` (+2 provider-failure cases), `docs/final-audit/07-KNOWN-LIMITATIONS.md`
  (eight rows), this entry, and the evidence directory.
- What this does not establish: the provider, daemon and database failures are **injected in the client**
  (a transport function, a fake runner, a pool proxy), not a real outage, daemon failure or live provider;
  the effect bodies are fixtures, so this is not external fencing and not exactly-once delivery; the
  Docker-level sandbox failure modes still arrive as an exit code and are untested; a mid-stage outage
  leaves the run `running` with no verdict, which an operator must resolve. Verdict remains **NOT READY**,
  unchanged in kind: seven failure rows now have executed evidence and cancellation is a named gap, but
  the deployment-readiness gaps (external fencing, stalled-claim recovery, mixed-version rollout,
  trusted project identity, committed-tree benchmark comparison) are untouched by this pass.

## 2026-11-01 — rollback/epoch interlock: the FA-049 residual, closed at the database

- Authorized scope: make a pre-`0019` writer **fail closed** at the database boundary, or record why it
  cannot be done safely. Working from `8daf142`/`b4884e3`/`587a1cb`; **nothing committed, pushed,
  deployed or published**, no sibling checkout touched, no reset/clean, no model call and no spend.
- The gap, reproduced first: at schema `0020`, a plain `pg` client doing the three writes a pre-`0019`
  build performs on `stage_effect` — claim (INSERT), complete (UPDATE), release (DELETE) — with no
  session setting was **accepted for all three**, 1 row each. Evidence:
  `docs/final-audit/evidence/rollback-interlock-2026-11-01/00-probe-before-guard.txt`.
- The fix is migration `0021_stage_effect_epoch_guard`: `stage_effect_require_epoch()` plus a
  `BEFORE INSERT OR UPDATE OR DELETE` row trigger that raises unless the session setting
  `buildasaas.effect_epoch` equals this epoch. `PostgresEffectLedger.claim/complete/release` now run in
  their own transaction with `set_config(…, is_local => true)` — `SET LOCAL`, not `SET`, because the
  connection returns to the pool and a session-scoped attestation would be inherited by the next writer
  and silently switch the guard off. `EFFECT_CLAIM_EPOCH` in `apps/worker/src/drain.ts` is now the
  ledger's `EFFECT_WRITE_EPOCH`, so the boot-time boundary and the guard cannot drift apart; every
  fixture that writes `stage_effect` directly makes the same attestation (no bypass, the trigger runs).
- Same probe with the guard: INSERT, UPDATE and DELETE all **refused**, the attacked claim untouched
  (`applied_at` null, `owner_token` still `owner-a`), and the identical UPDATE from an attested writer
  accepted. `01-probe-after-guard.txt`; the live trigger and function read back from the catalogue in
  `07-schema-after-migration.txt`.
- Commands and results, all **exit 0** unless stated, Windows / Node 24.15.0 / pnpm 12.6.0, `NODE_ENV=test`,
  `NODE_OPTIONS=--max-old-space-size=768`, one package at a time, `--maxWorkers=1 --minWorkers=1`, isolated
  PostgreSQL `audit_recovery_20261031_v2` on 55432 and Redis on 56379, `BUILDASAAS_INTEGRATION_TESTS=1`.
  Logs in `docs/final-audit/evidence/rollback-interlock-2026-11-01/`:
  `@buildasaas/memory` whole package **26 files / 149 tests passed**, 0 skipped, all 16 gated suites ran
  (`03-memory-package.log`); the four affected suites (`effect-epoch-guard`, `effect-ledger`, `recovery`,
  `reconcile`) **4 files / 32 passed** (`02-targeted-effects.log`); `@buildasaas/worker` whole package
  **27 files / 229 passed**, 0 skipped (`04-worker-package.log`), and `effect-integrity` + `drain` re-run
  after the last edit **21 passed** (`08-worker-recheck.log`); `turbo run typecheck` across the repo
  **49/49 tasks, 27 packages**; `git diff --check` clean; `node scripts/verify-docs.mjs` OK; `pnpm lint`
  exit 0.
- Not vacuous: with the trigger dropped, **6 of the 8** guard assertions fail — the refusal assertions —
  and pass again once migration 0021 is re-applied (`05-guard-removed-test-can-fail.log`,
  `06-guard-restored-green.log`). The two that still pass are the ones not about the guard: the
  `owner_token` filter on historical rows, and the re-apply test, which re-creates the trigger itself.
- The 8 new assertions are on rows, not on return values: no row after a refused INSERT; `applied_at`
  still null after a refused UPDATE; the row still present after a refused DELETE; refusal of the
  *previous* epoch `0019_effect_claim_owner` (the guard is on the value, not on any setting); the
  attestation gone after `COMMIT` on the same session; ledger claim/complete/release over a
  single-connection pool with no attestation left behind; historical unowned claims still stalled,
  readable and un-completable; and the migration SQL re-applied twice with exactly one trigger and
  `runMigrations` reporting nothing to apply.
- Files changed, all uncommitted: `packages/memory/src/migrations.ts` (migration `0021`),
  `packages/memory/src/effect-ledger.ts`, `packages/memory/src/test-gate.ts`,
  `packages/memory/src/effect-ledger.integration.test.ts`,
  `packages/memory/src/recovery.integration.test.ts`,
  `packages/memory/src/effect-epoch-guard.integration.test.ts` (new, 8 tests),
  `apps/worker/src/drain.ts`, `apps/worker/src/drain.test.ts`,
  `apps/worker/src/effect-integrity.integration.test.ts`, `docs/DATA-MODEL.md`, `docs/DEPLOYMENT.md`,
  `docs/final-audit/03-DEFECT-REGISTER.md`, `docs/final-audit/08-FINAL-READINESS.md`,
  `docs/final-audit/09-FENCING-TRADEOFFS.md`, this entry and the evidence directory.
- What this does **not** establish: it is an attestation, not a fence — a writer that deliberately sets
  `buildasaas.effect_epoch`, or a role that owns `stage_effect` and can `DROP TRIGGER`, is not stopped,
  and `TRUNCATE` is outside row triggers (same privilege as dropping the trigger). Mixed generation is
  still wrong while it lasts, only differently: an old worker whose claim now raises can still write `run`
  rows, so a run can end `failed`/`unresolved` although its effect was never applied. Applying `0021`
  while old workers are live makes those workers fail on their next effect write — intended, and the
  reason the drain order in `docs/DEPLOYMENT.md` §8 comes first. There is still no external fencing and no
  exactly-once effect. Verdict remains **NOT READY**, unchanged in kind: the rollback/epoch interlock is
  now enforced at the database, and the readiness gap that remains in its place is the one the register
  already names — a fence a *deliberate* writer cannot bypass.
- **Decision recorded 2026-11-01:** at-most-once is the product contract for arbitrary external effects.
  External fencing and exactly-once are explicitly not claimed; per-integration fencing/idempotency may
  be added where the target supports it. See `09-FENCING-TRADEOFFS.md` and `08-FINAL-READINESS.md`
  contract item 1.

## 2026-11-01 — policy binding: built-in handlers bound, four gaps named

- Plan: the written plan in the user's plans directory (policy binding + project identity, 2026-11-01).
  Base: branch `final-audit`, code commit `2990e7c`, working tree as found. **Nothing committed, pushed,
  deployed or published; no provider was called and nothing was spent.** Every change below is
  uncommitted, for the user to commit.
- **Inventory first**, in `evidence/policy-binding-2026-11-01/00-inventory.md`: every handler
  registration (`WORKER_HANDLERS`, the merge point in `bootstrapWorker`, agent path, research, release,
  deployment, remediation, the generic sandbox handler, mesh dispatch) and every internal effect (model
  call, provider attempt, workspace write, sandbox exec, knowledge write, knowledge read, web egress,
  install/check egress, registry push, deployment provider call) with whether policy is checked at that
  seam. It found one effect seam with no check (the agent path's rejected-revision knowledge write), one
  more with no authorizer at all (the release registry push), and one handler family whose resource
  genuinely cannot be bound at registration (deployment).
- **Bound at registration** (`StageHandler.requiredAuthorization`, enforced by the executor before
  policy, approval, the effect claim and the body): the four research stages `scope`/`collect`/
  `normalize`/`score` now declare `read/research:scope`, `web_fetch/research:sources`,
  `read/model:extractor`, `read/research:score` — the public template in `packages/contracts`, so
  `collect` is a `web_fetch` and no longer accepted as a `read`; `specify` and `package` were already
  bound; the generic `sandboxHandler` now binds `sandbox_exec` on an operator-declared
  `authorization.resource` when one is supplied. **Binding stays optional for `WORKER_HANDLERS` modules**:
  an existing custom module keeps working, which is a compatibility decision, not an oversight.
- **Named gaps, not guesses.** Mesh dispatch (a `capability` stage selects no local handler, so there is
  nothing to bind); the deployment handler (its resource is the caller-supplied `<projectId>:<environment>`
  target, so a static binding would be wrong or would refuse a legitimate deployment — `DeploymentService`
  authorizes the concrete operation from trusted state and re-checks it before the provider call); a
  generic sandbox handler registered without a resource; and `WORKER_HANDLERS`. FA-013 records each with
  what would close it.
- **Two seams now check policy where the effect happens**: the agent path's rejected-revision knowledge
  write (`write` on `knowledge:project:<id>`, advisory — a refusal skips the write and never changes the
  verdict) and the release registry push (`RELEASE_PUSH=1` authorizes `egress` on the repository's
  registry host **before** the build, so a refused push costs no build). The second is an operator-visible
  change: a releasing worker with `RELEASE_PUSH=1` now needs `egress` allowed, and `DEPLOYMENT.md` and
  `.env.example` say so.
- **Project identity (bounded).** A handler declares the param that names the run's project
  (`StageHandler.requiredProjectParam`; the agent and research stages declare `projectId`), and the
  executor denies a stage whose supplied project differs from the run's product *before* policy, approval,
  the claim and the body. Separately the worker supplies `runProductOf`, so a queued payload whose
  `productId` disagrees with the product on its own run row fails the run with `run.scope_mismatch` and no
  stage runs. The process-local session guard is unchanged. Both ids remain **caller-supplied**: this is
  consistency between records, not authentication, and no per-product authorization is claimed.
- **Blocker recorded, not half-implemented — approval-held internal calls.** An internal `authorize` that
  returns `require_approval` still fails the stage. Routing it into the inbox would raise one approval per
  internal operation (per file write, per model attempt, per egress host) from inside a running stage, each
  holding the queue lock for `APPROVAL_TIMEOUT_MS` while the executor holds the effect claim, and the
  console has no vocabulary for an internal operation. Under `POLICY_APPROVAL_THRESHOLD` or human-only
  mode the agent and research paths therefore cannot run at all. FA-013 states the problem and what a fix
  needs.
- **Commands and counts**, Windows 11 / Node 24.15.0 / pnpm 12.6.0, `NODE_ENV=test`,
  `NODE_OPTIONS=--max-old-space-size=768`, one package at a time, `--maxWorkers=1 --minWorkers=1`, isolated
  PostgreSQL `audit_recovery_20261031_v2` on 55432 and Redis on 56379 with `BUILDASAAS_INTEGRATION_TESTS=1`
  — all logs in `evidence/policy-binding-2026-11-01/01-commands-and-counts.md`: `packages/runtime` suite
  **12 files passed / 1 skipped, 207 passed / 3 skipped**, exit 0; its 3 Docker-gated tests then run with
  `SANDBOX_DOCKER=1` and **3 passed**; `apps/worker` focused (`research-path`, `release`,
  `boot.integration`) **77 passed**, exit 0; the whole worker package **27 files / 246 passed, 0 skipped**,
  exit 0, 58.40 s; `turbo run typecheck` **49/49 tasks**, exit 0; `pnpm lint` 0; `node scripts/verify-docs.mjs`
  OK; `git diff --check` clean.
- An earlier whole-worker run reported 26/27 files and 245/246 tests with Vitest's *Worker exited
  unexpectedly* at 879 MB free — the host-memory failure already recorded above, not an assertion. The
  missing file (`pending-dispatch.integration.test.ts`) passed 3/3 alone and the package then passed in one
  run; both logs are kept.
- **The new tests are not vacuous.** Three focused proofs, each made by removing the mechanism and restored
  afterwards: with the `collect` binding removed the forged-action test fails (`expected 'succeeded' to be
  'denied'`); with the executor's stage-project comparison removed the mismatch test fails; with
  `checkRecordedScope` removed both run-record mismatch tests run their stage instead of refusing.
  `apps/worker/src/agent-path.test.ts` and `research-path.test.ts` also had their FA-038 assertions updated
  from `failed` to `denied`: the refusal now happens in the executor before the handler instead of inside
  it, and the run still ends `failed`.
- Files changed, all uncommitted: `packages/runtime/src/types.ts`, `executor.ts`, `sandbox-handler.ts`,
  `agent-path.ts` and their three test files; `apps/worker/src/research-path.ts`, `agent-path.ts`,
  `release.ts`, `main.ts` and four test/integration files; `docs/POLICY-AND-GOVERNANCE.md`,
  `docs/API.md`, `docs/DEPLOYMENT.md`, `.env.example`, `docs/final-audit/03-DEFECT-REGISTER.md`
  (FA-013), `docs/final-audit/08-FINAL-READINESS.md` (gap 6), this entry and the evidence directory.
- What this does **not** establish: general policy isolation, authenticated ownership, or that every
  handler's declared action is correct (binding enforces what a handler declares, and a wrong declaration
  is only as good as its review). A custom `WORKER_HANDLERS` module, a mesh-dispatched stage, the
  deployment handler and an unconfigured sandbox registration keep the behaviour documented in FA-013.
  Verdict remains **NOT READY**, unchanged in kind: the readiest of the policy gaps are now closed with
  evidence and the remaining ones are named with what would close them.

## 2026-11-01 — two-phase pass accounting on every live benchmark path

- Base `fe945e1`, branch `final-audit`, uncommitted working tree; every pre-existing untracked file preserved
  (no reset, clean, force-push or sibling checkout). **No commit, push, deployment or publication**, and no
  model provider was called: `LIVE_MODEL` was unset for every command in this pass.
- **Inventory first** (`evidence/accounting-2026-11-01/00-inventory.md`): 14 paths that can call a model, read
  from the source. Four can spend on a live pass — `run --executor live`, `calibrate`, `capstone` and
  `learn` (drafting via `routeModel`, validation via `createLiveExecutor`). Before this pass all four could
  spend **before recording**: `run` recorded on `onRecord` (after the executor *and* the acceptance scorer),
  calibration and the capstone wrote the ledger once at the end from spend held in memory, `learn` added both
  kinds at the end with a single `addToPassLedger`, and `routeModel` returned only `costUsd`, so a drafting
  call whose provider reported nothing was recorded as a known `$0`. `verify-live` and `self-test` inject a
  fake transport (cannot spend), `train` refuses any non-stub port, and the remaining commands have no model
  port. Product paths (worker agent path, research path, orchestrator gateway) call models through the
  gateway with a **process-local** ledger; they are named gaps, not claimed.
- **Two-phase ledger** (`benchmark/src/pass-budget.ts`): `beginPassAttempt` writes a durable intent (unique
  id, route, ISO time) **before** a live call can reach a model; `finalizePassAttempt` closes it with the
  measured usage or as unknown; `assertKnownPassUsage` refuses when an intent is still open, with the route
  and id in the message, alongside the existing unknown-usage and legacy-nonempty refusals. A corrupt or
  unreadable ledger is still refused, never reset; an absent one is still an empty pass. Updates are
  serialized by a lock file (`withPassLedgerLock`; a stale lock is broken after `PASS_LOCK_STALE_MS`, a lock
  that does not clear inside `PASS_LOCK_WAIT_MS` is refused) and written temp-then-rename, so a failed write
  leaves the previous content and no reader sees a half-written ledger.
- **One recorder, four entry points** (`benchmark/src/pass-accounting.ts` plus hooks in `runner.ts`,
  `calibration.ts`, `capstone.ts`): `runSplit` gained `onAttemptStart`/`onAttemptEnd` (the end hook runs
  exactly once per start, including when the run throws), `runCalibration` forwards them, `runCapstone` gained
  `attempts`, and `cli.ts` wires `run`, `calibrate`, `capstone` and `learn` through `runAttemptHooks` /
  `capstoneAttemptHooks` / `withRecordedAttempt`. A draft counts as zero runs; a validation as one. A run or
  scenario whose usage is incomplete is finalized as unknown and **stops the pass** rather than letting the
  next one spend against a subtotal. `routeModel` now returns the unknown attempts its own call produced. The
  held-out split refusals (freeze, `--confirm-test`, corpus re-verification) are untouched.
- **Tests, all fakes** (`benchmark/src/pass-budget.test.ts`, new `pass-accounting.test.ts`, plus
  `runner`/`calibration`/`capstone`): an intent refuses a preflight until finalized; a finalized intent adds
  spend and clears; missing usage becomes unknown; a second intent while one is open is refused; finalizing
  an unknown id is refused with the ledger unchanged; a real **child process** that dies between intent and
  outcome leaves the intent and refuses; a nonsense spend is refused with the file byte-identical; the write
  leaves no temp file; a held lock is refused and a stale lock broken; **three processes × four updates
  produce exactly twelve** (12 × 0.01 = 0.12) on one ledger; a pass stops after one run on unknown usage; a
  thrown run is closed as unknown and its own error rethrown; a crashed intent stops the pass before the
  executor runs; and a live capstone with a no-usage provider stops before its second scenario.
- **The new tests are not vacuous.** Three mechanisms removed and restored: the recorder's refusal
  (3 failed / 10 passed), the `onAttemptStart` call in `runSplit` (4 failed / 2 passed), and the lock body on
  a copy of the module (7 of 12 updates survived and one writer failed). Logs: `06`, `07`, `09` in the
  evidence directory.
- Windows 11 / Node 24.15.0 / pnpm 12.6.0, `NODE_ENV=test`, `NODE_OPTIONS=--max-old-space-size=768`,
  `--maxWorkers=1 --minWorkers=1`, `LIVE_MODEL` unset. `benchmark` TypeScript no-emit and build exit 0;
  `src/pass-budget.test.ts` **29 passed**; `src/pass-accounting.test.ts src/runner.test.ts
  src/calibration.test.ts src/capstone.test.ts` **40 passed**, exit 0; the whole benchmark package
  **333 passed / 8 skipped** (24 files passed, 1 skipped = the Docker-gated acceptance-image suite), exit 0,
  853.44 s; `packages/model-gateway` **128 passed**, exit 0. `git diff --check` exit 0, `node
  scripts/verify-docs.mjs` OK, `corepack pnpm lint` exit 0. Logs in `evidence/accounting-2026-11-01/`.
- Five edited files came back with CRLF against `.editorconfig`'s `end_of_line = lf` and were normalized to
  LF; `git diff --ignore-cr-at-eol` shows the same hunks, so no content changed, and the targeted suites were
  re-run afterwards. The diff is **9 code files + 3 documents + 2 new test/source files**, +814/−98 tracked.
- Files changed, all uncommitted: `benchmark/src/pass-budget.ts` (two-phase protocol, lock, atomic write),
  `benchmark/src/pass-accounting.ts` (new), `benchmark/src/runner.ts` (attempt hooks),
  `benchmark/src/calibration.ts` (forwarding), `benchmark/src/capstone.ts` (per-scenario hooks),
  `benchmark/src/live-executor.ts` (`routeModel` reports unknown usage), `benchmark/src/cli.ts` (four entry
  points wired), `benchmark/src/pass-budget.test.ts`, `benchmark/src/pass-accounting.test.ts` (new),
  `benchmark/src/calibration.test.ts`, `benchmark/src/capstone.test.ts`, `docs/final-audit/03-DEFECT-REGISTER.md`
  (FA-034), `05-EVALUATION.md`, `08-FINAL-READINESS.md` (gap 7), this entry, and the evidence directory.
- What this does **not** establish (`evidence/accounting-2026-11-01/08-closed-vs-gaps.md`): gateway cost
  reservations and unknown-attempt holds stay **process-local** and are lost on restart, and no durable hook
  was added — it would have to write on every provider attempt from inside `DefaultModelGateway`, with no
  store, no bound on the writes and no recovery rule for holds left by a killed process; `recordUnknown`
  remains optional, so a custom ledger can omit it. The product's worker and orchestrator paths record only
  reported usage durably. An unfinished intent is reconciled **manually** (no automatic settlement), and the
  lock's staleness rule is a heuristic. No live pass was run, so nothing here is evidence about a real
  provider's bill; the held-out split was not run. Verdict remains **NOT READY**, unchanged in kind: pass
  accounting is closed on the live benchmark paths with evidence, and the named remainder is gateway
  durability plus manual recovery.
- Next three actions: (1) design a durable gateway ledger seam (attempt-intent + settle, with a bounded store
  and a stale-hold recovery rule) so product paths can record unknown usage durably; (2) decide and implement
  an operator-settled reconciliation for an open pass intent, with the provider statement as its input;
  (3) repeat the documented live-model rehearsal on this tree once a spend approval exists.

## 2026-11-01 — cancellation: durable intent, API route, stage-boundary checks

- Base `0c28395`, branch `final-audit`, uncommitted working tree; every pre-existing untracked file
  preserved (no reset, clean, force-push or sibling checkout). **No commit, push, deployment or
  publication**, and no model provider was called. The row this closes was recorded as *blocked* in
  `07-KNOWN-LIMITATIONS.md` and `evidence/failure-matrix-2026-11-01/05-cancellation-gap.txt`; the gap
  record stays as the history of what was missing.
- **The design implemented, verbatim from that record**: a cancellation is a request about *intent*,
  never a claim that an effect was rolled back. A durable intent (`cancel_requested_at`,
  `cancel_requested_by`, `cancel_reason`, plus one `run.cancel_requested` event, one transaction under
  a row lock), an operator route `POST /api/runs/:id/cancel`, and stage-boundary checks in the
  executor. A stage already running is not interrupted and its claim is not released; `canceled` is
  terminal only where the attempt can attest that it stopped; an unresolved stage leaves the run
  unresolved.
- **Migration `0022_run_cancel`** (`packages/memory/src/migrations.ts`): three additive columns
  (`ADD COLUMN IF NOT EXISTS`, so every older row reads "no intent") and the `run_status_check`
  constraint dropped and re-added to admit `canceled` — named explicitly because `0012_run_state`
  declared it inline as `run_status_check`. Re-runnable: the drop makes a second application a no-op.
- **Run store** (`packages/memory/src/run-store.ts`): `requestCancel(runId, {actor, reason}, audit?)`
  returns `requested` / `already-requested` (idempotent, no second event) / `missing` /
  `already-terminal`, refuses a blank actor, stores an absent or blank reason as `NULL`, and issues no
  `stage_effect` statement at all. `cancelRequested(runId)` is the read the executor uses; a run with no
  record answers `false`. `PersistedRunStatus` and `TerminalRunStatus` admit `canceled`, `RunRecord`
  carries `cancelRequestedAt`, and the in-memory store in `packages/runtime/src/run-store.ts` mirrors
  every rule — including `pending`, which it could not represent before.
- **API** (`apps/api/src/app.ts`, `ports.ts`, `fakes.ts`, `main.ts`, `packages/contracts`): the route
  takes an optional `{reason?}` (an absent body is `{}`), writes the intent and its audit event through
  the same store, and answers `202` for a new intent, `200` for one already recorded, `404` for an
  unknown run, `409` for a terminal one. `RUN_STATUSES` gains `canceled` so `GET /api/runs?status=` and
  the console's status chip cover it; `CancelRunBodySchema` and `CancelRunResultSchema` are the wire
  contract.
- **Executor** (`packages/runtime/src/executor.ts`): three boundary reads of the intent, none inside a
  stage body — before `runs.start` (a queued run is recorded `canceled` with no stage attempted, no
  claim and no `run.started`), at the top of each stage (no policy decision, no claim, no body), and
  once after a stage settles (`completed`, or a declared `failed`), which is the only boundary that can
  record `canceled` for a run whose last stage was already in flight. The `unresolved` paths are
  untouched, so an unknown effect stays unknown. `finish(canceled)` writes one terminal event of its
  own type, `run.canceled`; every claim path — take, complete, release — is exactly what it was.
- **Agent path** (`packages/runtime/src/agent-path.ts`, `apps/worker/src/agent-path.ts`, `main.ts`): an
  optional `beforeRevision` hook, wired from the same store the executor reads, is consulted before each
  revision of the bounded loop. A canceled revision stops there with no further model call and no
  further workspace write, and declares `unresolved` rather than `failed`: earlier revisions may already
  have written files, and a cancellation is not a claim that they were undone.
- **Tests**: `packages/memory/src/cancellation.integration.test.ts` (7, real PostgreSQL: intent +
  audit in one transaction, `PostgresEventLog.verify()` valid, idempotency, missing/terminal, a stored
  `canceled` verdict, a claim left exactly as it was and still completable by its owner, `NULL` reason,
  blank actor); `packages/memory/src/run-store.test.ts` (+4 unit: one transaction, no `stage_effect`
  statement, terminal refusal writes nothing, idempotent read, rollback when the audit cannot append);
  `apps/worker/src/cancellation.integration.test.ts` (4, real PostgreSQL + the real executor: queued →
  canceled with no body and no claim, and never dispatched again once terminal; a running stage settles
  then `canceled` with its claim completed and no `stage_effect` row for the next stage; an unresolved
  stage leaves the run unresolved, its claim stalled and on the worklist; `GET`-side `list({status})`
  sees it); `packages/runtime/src/executor.test.ts` (+6: queued, first-claim boundary, settled stage,
  last-stage `canceled` not `succeeded`, unresolved mid-stage, failed-then-canceled); `packages/runtime/src/agent-path.test.ts` (+1: revision boundary);
  `apps/api/src/app.test.ts` (+6: 401, 202 + event + untouched status, absent/mismatched body,
  idempotent 200 with one event, 404, 409); `packages/contracts/src/index.test.ts` (statuses, body and
  result schemas). **43 new or extended tests.**
- **The new tests are not vacuous** — five mechanisms removed and restored, one at a time
  (`06a`–`06f` in the evidence directory): the pre-start check (`2 failed / 27 passed`), the
  before-claim check (`2 failed / 27`), the settled-stage check (`1 failed / 29`), the agent-path
  revision hook (`1 failed / 113`), the status CHECK reverted to its pre-`0022` form in the live
  database (`2 failed / 5`, "violates check constraint run_status_check"), and the store's terminal
  guard (`3 failed / 19`).
- Windows 11 / Node 24.15.0 / pnpm 12.6.0, `NODE_ENV=test`, `NODE_OPTIONS=--max-old-space-size=768`,
  `--maxWorkers=1 --minWorkers=1`, one package at a time, isolated PostgreSQL/Redis (`DATABASE_URL`,
  `REDIS_URL`, `BUILDASAAS_INTEGRATION_TESTS=1`). `corepack pnpm build` **27/27 tasks** exit 0.
  `packages/memory` **160 passed** (27/27 files); `packages/runtime` **214 passed / 3 skipped** (the
  Docker-gated `agent-path-sandbox.integration.test.ts`, unrelated and pre-existing — run with
  `SANDBOX_DOCKER=1` it is **3/3 passed**); `apps/api` **35 passed**; `apps/worker` **250 passed**;
  `packages/contracts` **11 passed**; `apps/control-ui` **21 passed**; `apps/orchestrator` **41 passed**.
  Logs in `evidence/cancellation-2026-11-01/`.
- Files changed, all uncommitted: `packages/memory/src/migrations.ts` (`0022_run_cancel`),
  `packages/memory/src/run-store.ts` (intent write/read, `canceled`, `cancelRequestedAt`),
  `packages/memory/src/run-store.test.ts`, `packages/memory/src/cancellation.integration.test.ts` (new),
  `packages/runtime/src/run-store.ts` (port + in-memory parity), `packages/runtime/src/executor.ts`
  (boundaries, `run.canceled`), `packages/runtime/src/agent-path.ts` (`beforeRevision`),
  `packages/runtime/src/executor.test.ts`, `packages/runtime/src/agent-path.test.ts`,
  `packages/runtime/src/idempotency.test.ts` (the fake store satisfies the port),
  `packages/contracts/src/index.ts` + `src/index.test.ts`, `apps/api/src/app.ts`, `ports.ts`, `fakes.ts`,
  `main.ts`, `app.test.ts`, `apps/worker/src/agent-path.ts`, `apps/worker/src/main.ts`,
  `apps/worker/src/concurrency.integration.test.ts`, `apps/worker/src/cancellation.integration.test.ts`
  (new), `apps/control-ui/src/components.tsx`, `docs/API.md`, `docs/DATA-MODEL.md`,
  `docs/final-audit/07-KNOWN-LIMITATIONS.md`, `08-FINAL-READINESS.md` (gap 5), this entry, and the
  evidence directory.
- What this does **not** establish (`evidence/cancellation-2026-11-01/10-what-it-does-not-do.md`):
  nothing aborts a provider call or a sandbox command already in flight — there is no caller-supplied
  `AbortSignal` to either, so cancellation is *cooperative* and lands at the next boundary; no worker is
  fenced or killed, and a canceled run is not made re-runnable; the intent is polled (one indexed read
  of the `run` row per boundary, so per stage); a canceled-but-`pending` run keeps its dispatch payload
  and may still be delivered — the executor, not the API, records the verdict, because the API cannot
  know whether a worker just started it; an agent-path cancel leaves the run `unresolved` rather than
  `canceled` (its code stage may already have written files), so a human still closes it; the console
  has no cancel control — the route is API-only; and no live-model run exercised any of this, because
  no spend was approved.
- Next three actions: (1) thread a caller-supplied abort through `ModelGateway` and `SandboxRunner` so a
  cancel can interrupt a call in flight instead of waiting for the boundary; (2) add the operator
  control to the console (`POST /api/runs/:id/cancel`, with `cancelRequestedAt` on the run page) once
  the run record's field is on the wire contract for the UI; (3) decide whether an agent-path cancel
  should be able to close the run `canceled` — it needs a stage verdict that separates "stopped on
  request" from "effect unknown", which the current `StageStatus` union does not have.

## 2026-11-01 — deployment/rollback rehearsal against the local compose provider

- Base `b1e7ab0`, branch `final-audit`, uncommitted working tree; every pre-existing untracked file
  preserved (no reset, clean, force-push or sibling checkout). **No commit, push, deployment to a real
  environment or publication**, and no model provider was called and nothing was spent. This closes
  readiness gap 9 *to the extent it was actually exercised*: a local Compose rehearsal, not a production
  soak, rollout or provider deployment. Evidence: `evidence/deployment-rehearsal-2026-11-01/`.
- **What was rehearsed, against real Docker.** `scripts/rehearse-deployment-compose.mjs` drives
  `DeploymentService` — not just the provider — over `DockerComposeProvider`, `PostgresDeploymentStore`
  and `PostgresEventLog`, on a disposable Compose project and an isolated database
  (`audit_deployment_20261101`, migrated to `0022_run_cancel`). **55 assertions, 55 passed, exit 0.**
  - **A:** release A (`alpine:3`, digest `be2656061b53…`) `succeeded` — `requested → preparing →
    deploying → verifying → succeeded`, identity/health/behaviour `passed`, and `docker inspect` showed
    the container running exactly the requested digest (`Config.Image` `alpine:3`, `.Image`
    `be2656061…`), so identity is read from the environment rather than echoed from the request.
  - **B:** release B (`redis:7`, digest `b6b6e3dc0c09…`) `succeeded`, then a rollback to A's digest
    recorded **`rolled_back`** (not `succeeded`), `mechanism=redeploy-artifact` (the provider's declared
    capability, and `provider.calls.rollback` stayed 0 — the redeploy path was the one taken),
    `rollbackOf` naming B's deployment, the previous digest observed running again in a **new** container
    (`396d21bd…` → `1b602d63…`), i.e. a redeploy and not a switch.
  - **C, three non-success directions, each recorded honestly.** C1 a release declaring digest `c…c`
    while `redis:7` really runs: `failed` with `identity=failed, health=passed, behaviour=passed` — the
    digest check refused it, not the behavioural one. C2 an actor authorized only for `development`:
    `rejected`, the environment byte-identical before and after, the provider never called (`deploy=0
    rollback=0`), and no `deployment.deploying` in the chain. C3 a provider declaring `rollback: 'none'`
    (simulated, and labelled so): `rejected` by preflight on `provider.rollback`, no effect attempted.
    C1b rolled the failed deployment back to the known-good digest (`rolled_back`, `redeploy-artifact`).
  - **The record and the chain.** Six `deployment` rows: 2 `succeeded`, 2 `rolled_back` (both carrying
    `mechanism` and the id they reverted), 1 `failed`, 1 `rejected`. 36 events, every transition
    present, `PostgresEventLog.verify()` → `{valid: true, brokenAtSeq: null}`.
- **The gated suite, with the gate open.** `DEPLOYMENT_DOCKER=1 … vitest run src/docker-compose.integration.test.ts`
  → **3 passed, 0 skipped**; the whole package with both gates open → **8 files, 107 passed, 0 skipped**.
  No deployment coverage is hiding behind a gate.
- **Two things the rehearsal found.** (1) `DeploymentService.approvalFor` consults the approval store only
  when the request names a `runId`: the first attempt omitted it and every deploy sat at `blocked`, which
  is the documented fail-closed direction — the rehearsal was wrong, not the service, and the chain
  recorded `deployment.requested → deployment.blocked` with nothing attempted. (2)
  `docker-compose.integration.test.ts` passes and then **cannot tear down**: its `afterAll` runs
  `docker compose down` without `RELEASE_IMAGE`, so Compose rejects the project and the failure is
  swallowed (`stdio: 'ignore'`, exit code discarded) — one leaked container and network per run, which is
  where the pre-existing `buildasaas-dep-*` remnants on this daemon came from. Recorded, not repaired
  (outside this plan's scope), with the one-argument fix and a by-label cleanup in
  `docs/DEPLOYMENT.md` §9 and `evidence/deployment-rehearsal-2026-11-01/06-gated-suite-teardown.txt`. This
  rehearsal's own leftovers were removed; the daemon is back to the 15 containers it started with.
- **What it does not establish**, stated in the evidence rather than implied: no production, provider or
  registry deployment; no traffic switch (a rollback is a redeploy, so the service is down between the
  two containers); no run-driven deployment through `createDeploymentHandler`; no reconciliation sweep
  against real Docker; no provider failure mode (refusal/timeout/lost-ack) against a real-but-broken
  daemon; no concurrent, repeated or soaked cycle; and the two releases were `alpine:3` and `redis:7`,
  not an artifact built from this repository. The rehearsal is a script, so CI does not get this coverage.
- **Docs updated**: `08-FINAL-READINESS.md` gap 9 (rewritten: local rehearsal done, what remains named)
  and the "what would move" paragraph, plus a new proven-claim row; `docs/DEPLOYMENT.md` §9 (subsystem
  rehearsal and the teardown caveat). Gates: `git diff --check`, `node scripts/verify-docs.mjs`,
  `corepack pnpm lint` — see the evidence directory's `08-final-gates.md`.
- Next three actions: (1) fix the gated suite's teardown and assert `down`'s exit code, so a green run
  leaves nothing behind; (2) drive one deployment through the run-facing path (`createDeploymentHandler`
  + a real queue) so the state→`StageOutcome` mapping is exercised against Docker and not only unit
  tests; (3) either promote the rehearsal into a gated integration test that CI runs, or accept it as a
  manual check — the current state is coverage that exists only when someone runs it.

## 2026-11-01 — in-flight abort: a cancellation now reaches a model call and a sandbox command

- Branch `final-audit`, tip `4db9ffd`, uncommitted working tree on top of it; every pre-existing
  untracked file preserved (no reset, clean, force-push or sibling checkout). **No commit, push,
  deployment or publication**, and no model provider was called and nothing was spent. Evidence:
  `evidence/in-flight-abort-2026-11-01/`.
- **What changed, in one sentence**: the cooperative cancellation from earlier today also aborts the call
  a running stage has in flight, and an abort is still not evidence about an effect — the stage stays
  `unresolved`, its claim is untouched, and `canceled` is never written because a call was cut short.
- **Run-scoped cancellation source** (`packages/runtime/src/cancellation.ts`, new): one
  `AbortController` plus a poll of `RunStore.cancelRequested` every `CANCEL_POLL_INTERVAL_MS = 250` while
  a stage body runs. Started immediately before the body and stopped in a `finally` when it settles, so
  nothing polls between stages. A true intent aborts with a `CancellationRequestedError` (`name:
  'AbortError'`); a **failed** read is reported and ignored, never treated as a cancel; the timer is
  `unref()`d and cleared; `start()` is idempotent and refuses to restart an aborted source; one read is
  in flight at a time. The cost is named in `docs/API.md`: ~240 primary-key reads for a minute-long call.
- **The signal is threaded, and every combination is tested**: `StageContext.signal` (optional) →
  `handler.run`; `CompletionRequest.signal` → `ProviderCompletionRequest.signal` → `HttpRequestInit.signal`
  → `guardedTransport`, which sends `AbortSignal.any([caller, AbortSignal.timeout(...)])` — the timeout is
  combined with the caller's abort, never replaced by it, so a caller with no signal keeps exactly the
  behaviour it had; `SandboxRunRequest.signal` → the Docker runner, which kills the client and runs the
  existing `docker rm -f` cleanup before settling, rejecting with an `AbortError` (an already-aborted
  signal starts no container, and the listener is removed on settle).
- **Semantics, kept deliberately narrow**: an abort of the executor's own source makes the stage
  `unresolved` **whatever its body declared** and adds no claim write at all — a `retrySafe` stage that
  fails normally still releases (unchanged), an aborted one never reaches that branch. The run therefore
  reads `unresolved` with a reason naming the cancellation, and a human closes it. The boundary rules for
  `canceled` are unchanged. In the gateway, a caller abort is not retried and does not fall through to the
  next provider; the attempt is recorded as unknown usage with its reservation held.
- **Built-in paths forward it**: the agent path (every completion through `completeModel`, every
  `runner.run` — install, checks, QA, triage — and the acceptance leg, via an optional second parameter on
  `AcceptancePort.results`), the sandbox stage handler, and the research path (one injection point in
  `authorizedModel` covers extraction, clustering and the spec draft). **Custom ports may ignore the
  optional field, and a mesh-dispatched stage is not given it** — documented as limitations, with no
  bypass flag.
- **Tests (19 new or extended)**: `packages/runtime/src/cancellation.test.ts` (new, 6),
  `executor.test.ts` (+3), `sandbox-handler.test.ts` (+1), `agent-path.test.ts` (+2);
  `packages/model-gateway/src/signal.test.ts` (new, 10); `packages/sandbox/src/runner-abort.test.ts`
  (new, 4); `packages/research/src/model-extractor.ts` type only;
  `apps/worker/src/in-flight-abort.integration.test.ts` (new, 2, real PostgreSQL — a model call that never
  answers and a sandbox command that sleeps, both canceled through `PostgresRunStore.requestCancel`);
  `apps/worker/src/research-path.test.ts` (+1).
- **The tests are not vacuous** — five mechanisms removed and restored, one at a time, with the log of
  each run kept (`08a`–`08e`): the signal handed to a handler (**4 failed / 37 passed**, the in-flight
  tests timing out at their own bound), the poll (**6 failed / 33 passed**), the transport's combination
  (**3 failed / 7 passed**, the slow local call ending at 2024 ms against a 1.5 s bound), the sandbox
  abort listener (**1 failed / 3 passed**), and the gateway's three abort stops (**1 failed / 9 passed** —
  the aborted call resolved with the fallback provider's answer). The gateway mutation is recorded twice:
  removing only two of its three checks still passed, which is why the kept log is the run with all three
  removed.
- **Counts**: `corepack pnpm build` **27/27 tasks** exit 0. `packages/model-gateway` **138 passed**;
  `packages/sandbox` **43 passed / 5 skipped** (Docker gate; opened, **5 passed / 1 skipped**);
  `packages/research` **60 passed**; `packages/runtime` **226 passed / 3 skipped** (Docker gate; opened,
  **3 passed**); `apps/worker` **253 passed** (29 files, PostgreSQL + Redis, gate open); `apps/api`
  **35 passed**; `packages/memory` **160 passed**. Logs in `evidence/in-flight-abort-2026-11-01/`.
- Files changed, all uncommitted: `packages/runtime/src/cancellation.ts` (new),
  `packages/runtime/src/types.ts` (`StageContext.signal`), `packages/runtime/src/executor.ts` (the source,
  the abort verdict, the signal into the body), `packages/runtime/src/agent-path.ts`
  (`PathCompletionRequest.signal`, the stage binding, every runner call, `AcceptancePort`),
  `packages/runtime/src/sandbox-handler.ts`, `packages/runtime/src/index.ts`,
  `packages/model-gateway/src/types.ts`, `packages/model-gateway/src/transport.ts`,
  `packages/model-gateway/src/gateway.ts`, `packages/model-gateway/src/adapters/openai.ts`,
  `packages/model-gateway/src/adapters/anthropic.ts`, `packages/sandbox/src/types.ts`,
  `packages/sandbox/src/runner.ts`, `packages/research/src/model-extractor.ts`,
  `apps/worker/src/agent-path.ts`, `apps/worker/src/research-path.ts`, and the test files above; docs `API.md`,
  `DATA-MODEL.md`, `07-KNOWN-LIMITATIONS.md`, `08-FINAL-READINESS.md`, the failure-matrix README row 5,
  this entry, and the evidence directory.
- What this does **not** establish (`evidence/in-flight-abort-2026-11-01/10-what-it-does-not-do.md`): a
  custom port that ignores the optional `signal` is not aborted; a mesh-dispatched stage is not given it;
  the abort stops the caller waiting rather than proving the provider stopped its own work (unknown usage
  is held, not refunded); an aborted stage is `unresolved`, so a canceled run still needs a human; the
  claim is never re-armed; no worker is fenced; the poll costs a read every 250 ms per running body; the
  Docker abort path is proven with a mocked `spawn` (the identical timeout path is proven against real
  Docker); and no live model or live sandbox was exercised, because no spend was approved.
- Next three actions: (1) give the operator a control for this in the console, with the wording the
  semantics need ("this stops the call in flight; it does not undo anything"); (2) decide whether an
  agent-path or abort-stopped run should ever read `canceled`, which needs a stage verdict separating
  "stopped on request" from "effect unknown"; (3) thread the signal through `MeshOrchestrator` so the
  mesh path has the same reach as the local handlers.

## 2026-11-01 — resolving a stalled claim: `applied`, and a `not-applied` re-arm

- Branch `final-audit`, working tree on top of `d1f62c3`; every pre-existing untracked file preserved (no
  reset, clean, force-push or sibling checkout). **No commit, push, deployment or publication**, and no
  model provider was called — no spend. Evidence: `docs/final-audit/evidence/rearm-2026-11-01/`.
- **What changed, in one sentence**: an operator can now tell the ledger what really happened to a
  stalled effect claim and have it acted on — `applied` completes it, `not-applied` **deletes the stalled
  claim so a later attempt can take it again under a new owner token** (a re-arm) — with the resolution
  kept append-only, the epoch attested in the same transaction, and no automatic path anywhere.
- **The gap this closes (FA-048, readiness gap 2).** The previous recovery path could record a verdict
  about a run and an escalation about a claim, and left the claim exactly where it was. That was safe and
  it meant the effect was blocked forever: a later attempt read `stalled` and must not run the body, so a
  run whose worker died could be closed but never re-run. The evidence was being collected and had
  nothing to act on.
- **`PostgresEffectLedger.resolveClaim(key, outcome, evidence, actor, audit)`**, one transaction:
  `SELECT … FOR UPDATE` on the claim, then `applied` sets `applied_at` when null (never deleting), or
  `not-applied` deletes **only while `applied_at IS NULL`** — the predicate repeated in the `DELETE`, not
  just in the read, because that is the rule audit F1 is about. Returns the recorded resolution or `null`
  for a claim that does not exist. `listClaimResolutions(key)` reads a claim's history, which matters
  precisely because a re-arm removes the row it belongs to.
- **The resolution is append-only**: `stage_effect_resolution` (migration
  `0023_effect_claim_resolution`) with key, the operator's `outcome`, what the ledger did (`result`),
  `evidence`, `actor`, `at`; indexed by claim key and by time; a trigger refuses `UPDATE` and `DELETE`.
  `outcome` and `result` are separate columns so a mis-attestation (`not-applied` against a claim that
  turned out applied) reads as `already-applied` instead of as a resolution.
- **The API**: `POST /api/runs/:id/claim-resolution` with `{stageKey, effectKey, outcome, evidence:
  {reference, detail?}}`, acting as the configured operator. `200` with the resolution, `404` unknown
  claim, **`409` when `not-applied` meets a claim that is already applied** (nothing is deleted), `400`
  for a body that does not match `ClaimResolutionBodySchema` (`unknown` is not an outcome, an empty
  reference is not evidence). The same transaction appends `effect.claim_resolved`, and
  `effect.claim_rearmed` in addition when a row was really removed. Wire contract in
  `packages/contracts/src/index.ts`.
- **Epoch guard untouched, no bypass**: the operator's transaction attests `buildasaas.effect_epoch`
  with `set_config(…, is_local => true)` like every other ledger write, so the trigger still refuses an
  unattested writer — asserted after a resolution has run.
- **This is a deliberate override of at-most-once, and the docs say so in those words.** The system
  cannot verify that an effect did not happen; a wrong `not-applied` makes the next attempt apply it a
  second time. It is one claim at a time, requires a named evidence reference, is never called by
  reconciliation or any sweep, and cannot delete an applied row (`docs/API.md`, `docs/DATA-MODEL.md`,
  FA-048, readiness gap 2).
- **Tests (10 + 4 + 4 + 4)**. PostgreSQL (`packages/memory/src/effect-claim-resolution.integration.test.ts`,
  10): `applied` sets `applied_at`, no delete, a later claim reads `already-applied`, both attestations
  retained and readable; `not-applied` removes the row, keeps the resolution, and the new claim is owned
  by a **new** token while the stale owner's `complete`/`release` raise; refusals (missing claim,
  reference, actor, unknown outcome) write nothing; an applied claim attested as `not-applied` is never
  deleted; the concurrent case driven by hand under a held row lock **in both directions** (completion
  first: the resolution blocks, then answers `already-applied` and the row survives; re-arm first: the
  late completion fails); a pre-`0019` unowned row re-arms and its replacement is owned; the epoch guard
  still refuses unattested writes; the append-only trigger refuses `UPDATE`/`DELETE`; migrating twice is
  a no-op and `runMigrations` reports nothing new. In-memory parity (`idempotency.test.ts`, +4), API
  route (`app.test.ts`, +4: 401, 400s, `applied` idempotent with the operator as actor and the evidence in
  the chain, `not-applied` with both events, 404 and 409), contracts schema (+1).
- **The tests are not vacuous** — two protections removed and restored, one at a time, with the log of
  each run kept: dropping `applied_at IS NULL` from the re-arm `DELETE` (and disabling the
  `row.applied` branch) fails **2 of 10** (`06a`); disabling the owner-token filter in `complete` fails
  **4 of 19** across the new and existing ledger suites, the stale owner's `complete` resolving instead
  of rejecting (`06b`). A first attempt at the second mutation failed for the wrong reason (PostgreSQL
  could not type the parameter), and is recorded as discarded rather than kept.
- **Counts**: `pnpm build` **27/27 tasks** exit 0; `pnpm typecheck` **49/49** exit 0. `@buildasaas/contracts`
  **12 passed**; `@buildasaas/runtime` **230 passed / 3 skipped** (Docker gate — opened, **3 passed**);
  `apps/api` **39 passed**; `packages/memory` **170 passed** (28 files, PostgreSQL gate open);
  `apps/worker` **253 passed** (29 files, PostgreSQL + Redis gate open). `verify:db` was **not** run and is
  not claimed; the affected packages were run directly with their gates open.
- **Gates**: `git diff --check` exit 0, `node scripts/verify-docs.mjs` exit 0, `pnpm lint` exit 0 (one
  `no-unsafe-assignment` found and fixed on the way, and one false doc claim of my own that the docs gate
  caught).
- Files changed, all uncommitted: `packages/memory/src/migrations.ts` (migration
  `0023_effect_claim_resolution`), `packages/memory/src/effect-ledger.ts` (`resolveClaim`,
  `listClaimResolutions`, the resolution types and their validation),
  `packages/memory/src/effect-claim-resolution.integration.test.ts` (new), `packages/runtime/src/effects.ts`
  (`InMemoryEffectLedger.resolveClaim`, the optional interface members),
  `packages/runtime/src/idempotency.test.ts` (+4), `packages/contracts/src/index.ts` +
  `packages/contracts/src/index.test.ts`, `apps/api/src/app.ts` (the route), `apps/api/src/ports.ts`
  (`RecoveryDesk.resolveStalledClaim`), `apps/api/src/fakes.ts` (in-memory parity),
  `apps/api/src/main.ts` (wiring the ledger), `apps/api/src/app.test.ts` (+4); docs `docs/API.md`,
  `docs/DATA-MODEL.md`, `03-DEFECT-REGISTER.md` (FA-048), `08-FINAL-READINESS.md` (gap 2), this entry,
  and the evidence directory.
- What this does **not** establish (`evidence/rearm-2026-11-01/10-what-it-does-not-do.md`): the
  attestation cannot be verified, so a wrong one duplicates an effect and a wrong `applied` closes off an
  effect that never happened; it does not fence a live worker, which reports `unresolved` rather than a
  false completion but whose already-performed side effect is untouched; the concurrency proof is a
  controlled interleave, not a soak and not a real worker; there is no console UI, no bulk re-arm and no
  project scoping on the stall list; `TRUNCATE` and `DROP TRIGGER` still need table ownership, and a
  writer that deliberately sets the epoch is still not stopped.
- Next three actions: (1) put the route in the console with wording that cannot be mistaken for "retry" —
  it says the effect did not happen, and if that is wrong the effect runs twice; (2) require two named
  pieces of evidence, or a second operator, before a `not-applied` re-arm, since a single attestation is
  now sufficient to duplicate an effect; (3) page and project-scope `/api/recovery/stalled`, which is the
  list an operator has to work from.

## 2026-11-01 — mesh dispatch: the abort reaches it, and the card holds the authority

- Plan: the written plan in the user's plans directory (mesh-dispatched abort + authority, 2026-11-01).
  Branch `final-audit`, tip `f537c98`, working tree as found. **Nothing committed, pushed, deployed or
  published; no model provider was called and nothing was spent.** Every change below is uncommitted, for
  the user to commit.
- **Inventory first**, in `evidence/mesh-abort-2026-11-01/00-inventory.md`: every hop a mesh stage takes —
  stage loop → mesh body → `Orchestrator.runStage` → `AgentMesh.dispatch` → the worker's `handle` → the
  review round → the verifier fallback — with whether policy was checked at that hop and whether the
  run's cancellation reached a call there. It found two gaps: the only decision on a mesh stage was the
  executor's, argued from the **request's** action/resource, and the signal stopped at the port (the
  executor's own comment said the mesh "is not given the signal"). The tool registry executes nothing, so
  there was no tool call in the path to abort.
- **Cancellation, threaded.** `RunExecutor` forwards the attempt's `signal` into
  `MeshOrchestrator.runStage`; `Orchestrator.runStage` gives it to the producer dispatch and to
  `requestReview`, and checks it before each round; `AgentMesh.dispatch` takes a `signal`, refuses to
  start when it is already aborted (no task record — there is no in-flight work to describe), and races
  the agent against the abort, so the dispatch settles on the abort event rather than on the agent's
  promise. On abort the task is recorded `canceled`, no artifact is fabricated, the abandoned promise is
  drained (no unhandled rejection), and the worker is handed the same signal in
  `AgentDispatchOptions` so its own model/tool call can stop. An aborted review dispatch is **rethrown**
  instead of falling back to the orchestrator's own verifier, which would be another model call; the
  fallback is also checked before it runs. The stage ends `unresolved` (the executor's existing abort
  rule), its claim is neither completed nor released, and `canceled` is never written for a cut-short
  call. **The bound is the abort, not the call**: one poll interval (250 ms) to observe the intent, then
  one event-loop turn.
- **Authority, bound to the card.** `AgentSkill.authorization` declares the policy action/resource a
  capability performs; the executor reads it from the mesh (`MeshOrchestrator.requiredAuthorization`) and
  denies a mesh stage whose binding is missing, empty or different **before** policy, approval, the effect
  claim and the dispatch — so a refused mesh stage leaves no stalled claim for an operator, unlike a
  refusal raised after the claim. `AgentMeshOptions.authorize` is **required** (alongside
  `resolveProvenance`), the mesh authorizes the **card's** operation immediately before the agent runs —
  review dispatches included — and refuses a missing/empty/forged binding on its own boundary;
  `require_approval` is a refusal there because a dispatch has no inbox. The shipped roster declares one
  binding per skill (`read/model:planner`, `write/workspace`, `web_fetch/research:sources`,
  `migration/database:schema`, `release/environment:release`, `sandbox_exec/sandbox:tests`,
  `read/artifact:review`, …), and `apps/orchestrator` wires the mesh's authorizer to its own policy
  engine. **Custom compatibility is explicit**: the card field and the port member are optional in the
  type so existing code compiles, but neither absence is a bypass — a card that declares nothing is
  refused at dispatch, and a custom mesh port without `requiredAuthorization` denies every mesh stage
  rather than authorizing one on the caller's label.
- **Tests (16 new in `agent-runtime`, 3 in `runtime`, 1 durable in `apps/orchestrator`).**
  `agent-runtime/src/mesh-abort.test.ts` (7): a hung agent that ignores the signal settles at the abort
  (≤250 ms) with task `canceled` and no artifact; the worker receives the same signal and its gateway
  call sees it with **one** provider attempt (no retry, no fallback); an already-aborted dispatch records
  nothing and calls nothing; no signal behaves exactly as before; an aborted producer starts no reviewer
  and no verifier call; an already-canceled stage starts nothing; `throwIfAborted` carries the
  cancellation's own reason. `mesh-authority.test.ts` (9): the declared binding is reported and
  authorized, a forged label is refused before policy and the agent, a privileged skill renamed as a
  cheap read is refused, a capability with no binding is refused, an empty binding is refused, a denial
  and a hold both refuse. `runtime/src/agent-executor.test.ts` (+3): the signal reaches `runStage` and an
  abort ends the stage `unresolved` with its claim held; a missing binding and a renamed binding are
  `denied` before policy (zero decisions) and leave **no** claim. `apps/orchestrator/src/mesh-abort.integration.test.ts`
  (1, real PostgreSQL): cancel via `PostgresRunStore.requestCancel` while the agent's model call is in
  flight → `unresolved`, one agent call, no review, no second stage, claim retained and on the worklist,
  event chain valid, spend recorded unknown.
- **The new tests are not vacuous** — four mechanisms removed and restored, one at a time, logs in the
  evidence directory: the mesh's abort race (`06a`, **3 failed / 4 passed** — the three hanging cases hit
  their own bound), the executor's pre-claim binding refusal (`06b`, **2 failed / 4 passed** — the agent
  was dispatched: `expected [ 'build-api' ] to deeply equal []`), the mesh's forged-binding check (`06c`,
  **2 failed / 7 passed** — the forged dispatch *resolved*), and the executor forwarding `signal` (`06d`,
  **1 failed / 5 skipped**, timed out at 10 s).
- **Commands and counts**, Windows 11 / Node 24.15.0, `NODE_ENV=test`,
  `NODE_OPTIONS=--max-old-space-size=768`, one package at a time, `--maxWorkers=1 --minWorkers=1`:
  `packages/agent-runtime` **11 files / 105 passed**, exit 0; `packages/runtime` **13 files passed /
  1 skipped, 233 passed / 3 skipped**, exit 0, and the 3 Docker-gated cases then ran with
  `SANDBOX_DOCKER=1` → **3 passed**; `apps/orchestrator` **12 files / 42 passed**, exit 0, with
  PostgreSQL, Redis and `BUILDASAAS_INTEGRATION_TESTS=1`; `apps/worker` **29 files / 262 passed**, 0
  skipped, on the same services. Each package was typechecked, `agent-runtime` and `runtime` were built,
  and `apps/orchestrator`/`apps/worker` typecheck against the rebuilt `dist`. Logs in
  `evidence/mesh-abort-2026-11-01/`.
- **Final gates**, on the final tree: `corepack pnpm exec turbo run build typecheck --force
  --concurrency=1` **54/54 tasks, 0 cached**, exit 0, 1m35s; `corepack pnpm lint` exit 0 (one
  `prefer-promise-reject-errors` in `mesh.ts` found and fixed on the way); `node scripts/verify-docs.mjs`
  OK; `git diff --check` clean. Several edited files came back with CRLF and were normalized to LF with no
  content change; without that, `git diff --check` read every line as trailing whitespace. The diff is
  **24 tracked files, +998/−103**, plus three new test files and the evidence directory.
- **A test fragility found, and a fresh database used instead of deleting evidence.** The isolated
  database carried **1,024** unapplied `stage_effect` rows, and `listStalledEffects` orders
  `claimed_at ASC LIMIT $1` (max 1,000), so two pre-existing cancellation assertions about *new* rows
  failed on that database (`expected false to be true`) while passing on a clean one. Rather than
  deleting rows from a database other evidence refers to, this pass created
  `audit_mesh_abort_20261101` in the same disposable container and ran the service-backed suites there.
  The ordering/limit dependency in that helper is a real latent flake and is named here, not repaired.
  The worker package's single-process run also lost one file to Vitest's **"Worker exited unexpectedly"**
  at ~200 MB free RAM (the host failure already recorded twice in this log, not an assertion): 28/29
  files, 252 passed, and the lost file (`agent-path.integration.test.ts`, 10 tests) passed alone — which
  is why the worker evidence is a per-file matrix.
- Files changed, all uncommitted: `packages/agent-runtime/src/types.ts` (`PolicyBinding`,
  `AgentSkill.authorization`), `src/mesh.ts` (`authorize` required, binding resolution + forged/missing
  refusal, `signal`, `settledOrAborted`, `MeshAbortedError`, `throwIfAborted`, `requiredAuthorization`),
  `src/orchestrator.ts` (signal + authorization forwarding, per-round checks, abort rethrow,
  `requiredAuthorization`), `src/cards.ts` (roster bindings, `RosterExecutor` signal),
  `src/mesh-abort.test.ts` and `src/mesh-authority.test.ts` (new), `mesh.test.ts`,
  `mesh-injection.test.ts`, `mesh-provenance.test.ts`, `orchestrator.test.ts`, `cards.test.ts`,
  `wiring.test.ts` (fixtures); `packages/runtime/src/types.ts` (`MeshStageBinding`, port members),
  `src/executor.ts` (binding read + refusal, signal/authorization forwarded),
  `src/agent-executor.test.ts`, `src/executor.test.ts`; `apps/orchestrator/src/index.ts` (authorizer
  wiring), `src/agents.test.ts` (stage bindings), `src/mesh-abort.integration.test.ts` (new); docs
  `AGENTIC-MESH.md` (§4.1, §4.2), `API.md`, `POLICY-AND-GOVERNANCE.md`, `SECURITY-MATRIX.md` (two rows),
  `03-DEFECT-REGISTER.md` (FA-013), `07-KNOWN-LIMITATIONS.md` (cancellation and authority rows),
  `08-FINAL-READINESS.md` (gaps 5 and 6), this entry, and the evidence directory.
- What this does **not** establish (`evidence/mesh-abort-2026-11-01/08-what-it-does-not-do.md`): a worker
  body that ignores the optional signal is not stopped (the dispatch stops waiting for it); `AgentMesh`
  executes no tool, so a deployment's own tool call is authorized and aborted by that deployment; no
  general policy isolation — the binding covers what a mesh **dispatch** performs; a custom mesh port or a
  card with no declaration is a fail-closed incompatibility that a deployment must close; the abort stops
  the caller waiting rather than proving a provider stopped its own work, and unknown usage is held rather
  than refunded; a canceled mesh run is still `unresolved`, so a human closes it; no live model and no
  live container ran, because no spend or approval exists for one.
- Next three actions: (1) let an operator see and close a mesh-canceled run from the console, with the
  wording the semantics need; (2) decide whether a mesh stage that stopped on request should ever read
  `canceled`, which needs a stage verdict separating "stopped on request" from "effect unknown"; (3)
  make `listStalledEffects` reflect a caller's scope (or the newest claims) instead of the oldest 1,000
  rows, which is the flake this pass worked around rather than fixed.

## 2026-11-01 — durable unknown-usage accounting: an opt-in sink, a record, not a hold

- Base `e61f78f`, branch `final-audit`, uncommitted working tree; every pre-existing untracked file and
  evidence directory preserved (no reset, clean, force-push, sibling checkout or database reset).
  **No commit, push, deployment, publication or paid model call**; `LIVE_MODEL` unset throughout. The
  inventory of every unknown-usage path and every production gateway construction is
  `evidence/durable-accounting-2026-11-01/00-inventory.md`.
- **The problem, exactly.** The gateway held three things for an attempt whose usage nobody reported: a
  token reservation, a per-route cost reservation, and one `UnknownUsageAttempt` in the
  `InMemoryCostLedger`. All three were process state, so a restart forgot that the attempt had ever
  happened (FA-024). Two call sites produce them: `callTarget`'s catch (a failed attempt with no usage, a
  provider response whose usage could not be read, a caller abort) and `streamTarget`'s unfinished exit (a
  stream that ended without its final event, a caller that stopped reading).
- **The design implemented.** `DefaultModelGateway` takes an optional `unknownUsageSink`. When it is
  configured, an invoked attempt with unknown usage is written **in memory first** (unchanged), then
  handed to the sink **once**, then warned about as before. The record carries provider, model, route,
  tier, reason (`usage-not-reported` / `attempt-failed` / `caller-aborted` / `stream-terminated`), the
  token reservation, the cost reservation (`null` unless a per-route cap exists), latency, prompt version
  and — via the new optional `CompletionRequest.runId`/`stage`, set by the agent path's
  `usageRecordingModel` and the research path's model port — the run and stage. A sink failure is counted
  (`unknownUsageSinkFailureCount`), warned about with any URL redacted, and changes nothing: not the
  outcome, not the in-memory record, never an estimate into a known cost. Absent — every pre-existing
  construction — behaviour is byte-for-byte what it was.
- **The store and the wiring.** `packages/memory/src/unknown-usage-store.ts` (structural, no `pg` in the
  gateway) with migration `0024_model_unknown_usage`: `record` and a paged newest-first `list` (limit
  capped at 1000, validated), indexed by `(at, id)` and `(run_id, at)`, with the tier and reason unions
  asserted in the schema. It is wired into the two production constructions that own a pool: the worker's
  coder/reviewer gateways (`createWorkerModelGateways` → `createPathGateways`), which serve both the agent
  and research paths, and the orchestrator's `buildGateway`. The benchmark has no pool and keeps its own
  durable pass ledger, so no sink was invented there.
- **Tests, all fakes/Postgres** (`packages/model-gateway/src/unknown-usage-sink.test.ts`,
  `packages/memory/src/unknown-usage.integration.test.ts`, `apps/worker/src/unknown-usage.integration.test.ts`,
  `apps/worker/src/unknown-usage-wiring.test.ts`, plus one case in `apps/orchestrator/src/gateway.test.ts`):
  one record per unknown path with the right reason and route; a caller abort and a stream the caller
  stopped reading each recorded once; no record when the provider was never invoked; a throwing or
  rejecting sink changes neither the outcome nor the in-memory record and leaves the priced ledger and the
  route cap untouched; a sink that cannot write (a closed pool) is warned about and the call is
  unchanged; the reservation is reported as an estimate and charged nowhere; **a second pool and a second
  store read the row back while a fresh gateway has its full cap again** (restart simulation); one row per
  attempt across a retry, none for a reported call; a reason outside the union is refused by the database.
- **The new tests are not vacuous.** Four probes, each applied, run and reverted (logs 07-10): sink call
  disabled → 9 failed / 1 passed; sink failure re-thrown → 2 failed / 8 passed; in-memory record written
  only when no sink is configured → 4 failed / 6 passed; `list` ignoring its `runId` filter → 1 failed / 3
  passed.
- Windows 11 / Node 24.15.0 / pnpm 12.6.0, `NODE_ENV=test`, `NODE_OPTIONS=--max-old-space-size=768`,
  `--maxWorkers=1 --minWorkers=1`. `packages/model-gateway` **8 files, 148 passed**; `packages/memory`
  **29 files, 174 passed**; `apps/worker` **31 files, 260 passed**; `apps/orchestrator` **12 files, 43
  passed**; `packages/runtime` **233 passed / 3 skipped** (the pre-existing Docker-gated sandbox checks);
  `packages/research` **60 passed**. Turbo typecheck over the six affected packages exit 0; targeted
  ESLint exit 0.
- **The service-backed suites were re-run on both databases.** A fresh `audit_durable` database was
  created in the reused `buildasaas-final-audit-pg` container for the first pass. The container's
  default `audit` database is separately drifted — its `run` table lacks `dispatch_queue`,
  `dispatch_attempted_at` and `dispatch_fingerprint` while `schema_migrations` records `0018` — and
  an initial run there produced **20 failed / 154 passed**. That is not the repository's isolated
  database: `audit_recovery_20261031_v2` has the `0018` columns, was at `0023`, and after the new test
  applied `0024` all four suites pass there too (model-gateway 148, memory 174, worker 260,
  orchestrator 43). Neither database was reset; log 11 records the default-`audit` failure.
- Files changed, all uncommitted: `packages/model-gateway/src/unknown-usage.ts` (new: reason, record, sink,
  sink-failure describer), `src/gateway.ts` (option, ordered record → sink → warn, failure counter,
  reasons per exit path), `src/types.ts` (`runId`/`stage` attribution), `src/index.ts` (export),
  `src/unknown-usage-sink.test.ts` (new); `packages/memory/src/unknown-usage-store.ts` (new),
  `src/migrations.ts` (`0024_model_unknown_usage`), `src/index.ts` (export),
  `src/unknown-usage.integration.test.ts` (new); `apps/worker/src/agent-path.ts` (sink option through
  `createPathGateways`/`createWorkerModelGateways`, run/stage attribution),
  `src/main.ts` (sink over the pool), `src/research-path.ts` (attribution),
  `src/unknown-usage.integration.test.ts` and `src/unknown-usage-wiring.test.ts` (new);
  `apps/orchestrator/src/gateway.ts` (option), `src/main.ts` (sink over the pool), `src/gateway.test.ts`
  (one case); `packages/runtime/src/agent-path.ts` and `packages/research/src/model-extractor.ts` (the
  optional attribution fields); `docs/DATA-MODEL.md` (the new table),
  `docs/final-audit/03-DEFECT-REGISTER.md` (FA-024, FA-034), `08-FINAL-READINESS.md` (gap 7 and the verdict
  paragraph), this entry, and the evidence directory.
- What this does **not** establish (`evidence/durable-accounting-2026-11-01/12-closed-vs-gaps.md`): the
  **reservation** — the token hold and the per-route cost hold — is still process-local and a restart still
  forgets it; a row is a record, not headroom, and nothing re-establishes one. The record is not a provider
  invoice and nothing reconciles it: `estimated_usd` is a reservation upper bound, a provider that charged
  nothing still leaves a row, and settling a row is a human reading it against a provider statement. There
  is no automatic retention. The sink is optional, so a gateway built without one behaves as before and a
  custom gateway can ignore the port; only the two pool-owning production constructions were wired. A path
  that does not name its run leaves `run_id` NULL. No live model was called, so nothing here is evidence
  about a real provider's bill.
- Next three actions: (1) give an operator a read of `model_unknown_usage` — a console/API view with the
  run's own rows — and a documented way to settle one against a provider statement; (2) decide whether a
  reservation should be *durable* (an attempt-intent hold with a recovery rule for a killed process), which
  is a different seam from this record and was deliberately not smuggled in; (3) repeat the documented
  live-model rehearsal on this tree once a spend approval exists.

## 2026-11-01 — policy registration residuals closed

- FA-013 items 1, 3 and 4 are closed. `StageHandler.requiredAuthorization` now accepts either a static
  binding or a resolver over the stage context; the executor resolves it before policy, approval, the
  effect claim and the body, and an `undefined` result is a refusal. The deployment handler uses a
  resolver for `request_deploy`/`request_rollback` on `deployment:<projectId>:<environment>` from its own
  target params, while `DeploymentService` remains the authority for the real operation. `sandboxHandler`
  requires `authorization.resource` and throws at construction without it. `loadStageHandlers` refuses a
  module handler that declares neither a binding nor `readOnly: true`. The release producer and the
  registration share one resource helper, so the labels cannot drift.
- Verification: `packages/runtime` **240 passed / 3 skipped** (gated sandbox suite with `SANDBOX_DOCKER=1`:
  **9 passed**), `packages/deployment` **109 passed / 3 skipped** (compose suite with `DEPLOYMENT_DOCKER=1`:
  **3 passed**), `apps/worker` **264 passed**, `packages/agent-runtime` **105**, `apps/api` **39**,
  `apps/orchestrator` **43**; typecheck for runtime, deployment, worker and agent-runtime exit 0;
  `git diff --check`, `verify:docs` and repo-wide lint exit 0. Seven fail-before/pass-after probes are in
  `evidence/policy-registration-2026-11-01/`.
- Still open, recorded rather than guessed: a custom mesh port that omits `requiredAuthorization`
  (fail-closed: every mesh stage is denied), approval-held internal calls (the stage boundary remains the
  supported human gate), and caller-supplied project identity. The compatibility break is deliberate: an
  operator module must now say what it does, and an old deployment resource label is denied.
- No commit, push, deployment, publication or paid model call was made.

## 2026-11-01 — internal approvals: one stage gate, bounded to declared actions

- FA-013's internal-approval blocker is closed for the case it named — a stage the policy holds for a human
  whose internal checks then hold too — without a per-operation inbox. A handler now declares the policy
  actions its body performs (`StageHandler.internalActions`); the executor puts them in the **same** single
  `policy` approval it already raised (`internal action 'model_call' performed by stage 'code'`, sorted so a
  redelivery resumes the same row); and only an `approved` answer, after the stage re-authorizes to `allow`,
  becomes the attempt's `StageContext.approvedActions`. `coveredByStageApproval`
  (`packages/runtime/src/internal-approval.ts`) satisfies an internal `require_approval` for exactly those
  actions — a `deny`, a kill switch and an undeclared action all still stop the stage.
- The inventory the change was built from, every internal seam in the two path bodies and the actions each
  handler declares (`evidence/internal-approvals-2026-11-01/00-inventory.md`):

  | Handler | `internalActions` | Internal check → action |
  |---|---|---|
  | agent `plan` | `model_call`, `write`, `sandbox_exec` | planner/QA completion → `model_call`; QA test file → `write`; QA triage → `sandbox_exec` |
  | agent `code` | `model_call`, `write`, `sandbox_exec`, `egress` | coder/reviewer completion → `model_call`; candidate files → `write`; checks, install, acceptance → `sandbox_exec`; install and check hosts → `egress`; knowledge write → `write` |
  | agent `test` | `sandbox_exec`, `egress` | checks, install, acceptance, QA → `sandbox_exec`; the same hosts → `egress` |
  | agent `review` | `model_call` | reviewer completion → `model_call` |
  | research `scope` | *(none)* | it makes no internal check |
  | research `collect` | `web_fetch` | every request → `web_fetch` on `web:<host>` |
  | research `normalize` | `model_call`, `web_fetch` | extraction → `model_call`; the fetches it may trigger → `web_fetch` |
  | research `score` | `model_call`, `web_fetch`, `write` | clustering → `model_call`; ranking's fetches → `web_fetch`; findings → `write` |
  | research `specify` | `model_call`, `web_fetch` | ranking → `model_call`/`web_fetch`; drafting → `model_call` |

- **The bound.** One stage attempt's approval covers that attempt's declared actions, **by action name** —
  not per resource, not per call, not a lease, not something that survives the stage. A stage the policy
  *allows* without asking a human carries no set, so with `POLICY_APPROVAL_THRESHOLD=write` the agent path's
  `code` and `test` (and research `collect`) now run their declared internal effects while `plan`/`review`
  (research `normalize`/`score`/`specify`) are `read`/`generate`, ungated, and their internal `model_call` is
  still held. The paths therefore still do not run end to end under a threshold, and that is recorded in
  FA-013 and gap 6 rather than implied away.
- Verification: `packages/runtime` **252 passed / 3 skipped** (gated sandbox suite with `SANDBOX_DOCKER=1`:
  **3 passed / 0 skipped**), `apps/worker` **269 passed / 0 skipped** with the isolated PostgreSQL and Redis
  and `BUILDASAAS_INTEGRATION_TESTS=1`; `pnpm build` 27/27 and `pnpm typecheck` 49/49 exit 0; `git diff
  --check`, `verify:docs` and repo-wide lint exit 0. 12 new tests in `packages/runtime` and 5 in `apps/worker`;
  removing the coverage fails 8 of them (5 + 3), and the fail-before logs are filed in
  `evidence/internal-approvals-2026-11-01/`.
- Unchanged and still named: a custom mesh port without `requiredAuthorization` (fail-closed), approval
  coverage by action rather than resource, a custom port that ignores an optional hook, and caller-supplied
  project identity.
- No commit, push, deployment, publication or paid model call was made.
- **Superseded in part by the entry below**: the residual recorded here — that a stage the policy *allows*
  carries no approved set, so the paths stop at their first ungated stage — is closed by the stage-boundary
  probe. The rest of this entry stands.

## 2026-11-01 — internal approvals: the stage boundary probes declared actions

- The residual above is closed. When a stage's own policy decision is `allow` and its handler declares
  `internalActions`, `RunExecutor` authorizes each declared action once at the boundary, with the stage's
  actor/context and its own resource, before the effect claim and the body. A `deny` decides the stage
  there, naming the action, with no approval and no claim; a `require_approval` becomes the same single
  stage question (stage operation + declared actions) and sets `approvedActions` only after the human
  approves and the stage re-authorizes to `allow`; an `allow` changes nothing. A stage already held or
  denied is not probed. The probe claims no effect and runs no handler.
- With `POLICY_APPROVAL_THRESHOLD=write`, the agent and research paths now run end to end for their
  declared actions: `plan`/`review` and `normalize`/`score`/`specify` are allowed by their own labels but
  ask once about the `model_call` (and declared `web_fetch`/`write`) they perform.
- Verification: `packages/runtime` **257 passed / 3 skipped** (gated agent-path sandbox leg
  `SANDBOX_DOCKER=1`: **3 passed / 0 skipped**), `apps/worker` **272 passed** with the isolated PostgreSQL
  and Redis and `BUILDASAAS_INTEGRATION_TESTS=1`; runtime and worker typecheck exit 0; `git diff --check`,
  `verify:docs` and repo-wide lint exit 0. The probe's four outcomes and the ungated-`read` cases are in
  the runtime/worker tests; the fail-before logs are `08-fail-before-probe-runtime.log` and
  `09-fail-before-probe-worker.log` in `evidence/internal-approvals-2026-11-01/`.
- Bound, unchanged: coverage is by **action** for one attempt, with the probe on the stage's resource — a
  custom policy that gates the individual call's resource is outside it and the seam still fails that
  call; custom handlers, `WORKER_HANDLERS` modules and mesh dispatch declare nothing and cover nothing;
  the set is not a lease and does not survive the stage.
- No commit, push, deployment, publication or paid model call was made.

## 2026-11-01 — one-command full-tree gate (serial)

- `pnpm verify` is now `scripts/verify-serial.mjs`: build, typecheck, lint, `verify:docs` and
  `git diff --check`, then every workspace package's tests one after another with one Vitest worker.
  The 768 MB heap cap is scoped to the test children only; ESLint and the compiler keep their default
  heap, which is what made the first attempts fail.
- It passed on this host: **27 packages**, build/typecheck/lint/docs/diff green, with
  `BUILDASAAS_INTEGRATION_TESTS`, `REDIS_INTEGRATION`, `SANDBOX_DOCKER`, `DEPLOYMENT_DOCKER` and
  `LIVE_ACCEPTANCE_DOCKER` open. No gated suite was skipped. `packages/runtime` **260**, `apps/worker`
  **272**, the benchmark acceptance-image **8/8**, and the Docker-gated sandbox/deployment legs ran
  inline. Log: `evidence/verify-serial-2026-11-01/verify-serial.log`.
- `turbo run test --force --concurrency=1` still OOMs on this host; `pnpm test` remains the faster
  parallel path where memory allows. `pnpm verify` no longer depends on more than one worker's memory.
- No deployment, publication or paid model call was made. The branch push is source control, not a
  deployment.

## 2026-11-01 — single-operator project ownership allowlist

- `API_PROJECT_IDS` is the authenticated operator's ownership list. With it set, `POST /api/runs`
  requires a listed `productId` (`400` when absent, `403` when unowned) before the run is written.
  `WORKER_PROJECT_IDS` is the same list at the execution boundary: the executor's `authorizeProject`
  refuses an unowned or unscoped run before any stage is authorized or claimed, finishes it failed and
  records `run.scope_forbidden`. The existing `runProductOf` consistency check still catches a payload
  that disagrees with its intent row (`run.scope_mismatch`); ownership runs first.
- Tests: runtime executor **54 passed** (unowned, unscoped, throwing authorizer, owned), API
  config/app **41 passed** (allowlist parse, 202/403/400), worker project helper **3 passed**; typecheck
  for runtime, API and worker exit 0. The empty allowlist keeps the prior local/dev behavior; the bound
  is documented: this is one authenticated principal's ownership, not multi-tenant per-user authorization.
- No deployment, publication or paid model call was made.

## 2026-11-01 — durable provider-cost reservation holds (opt-in)

- Readiness gap 7's residual — "the reservation itself is process-local" — is closed for the **per-route
  cost hold**, opt-in. `DefaultModelGateway` takes an optional `reservations` store
  (`packages/model-gateway/src/reservations.ts`). After the local token and provider-cap reservations and
  **before** the adapter is called, the gateway writes a hold with the route, provider, model, the token
  and USD estimates and (when the caller names them) the run and stage — never the prompt. A success, or a
  failure that reported usage, settles it with what the provider reported; an attempt that never reached
  the provider releases it; an **unknown** outcome (no reported usage, a caller abort mid-attempt, a
  stream without its final event) leaves it **open**. A store that cannot be written fails the call closed
  with `ReservationHoldError`: the local reservations are released, no provider is called and no fallback
  is tried. A failing settle is counted (`reservationStoreFailureCount`) and warned and cannot change the
  result. No store configured is byte-identical to before. The streamed path holds the same reservation as
  the buffered one.
- `PostgresReservationStore` (`packages/memory/src/reservation-store.ts`, migration
  `0025_model_reservation_hold`) writes the hold, settles or releases only a row still `open` (a duplicate
  write is a no-op, not a rewrite — `settle`/`release` report whether they applied), records the actual
  tokens and cost, and lists open holds oldest first. The schema asserts the provider union and the
  `open|settled|released` union, and refuses a `settled` row without its actuals; there is no append-only
  trigger because settle and release are updates of the row that was opened.
- Recovery: `ProviderCostCaps.recover(route, usd)` re-applies a hold **without** the cap check, and
  `createWorkerModelGateways` now passes the store, takes an injectable transport and returns the concrete
  caps instance on `WorkerModelGateways.providerCaps`. `bootstrapWorker` lists the open holds and
  re-applies them **before it consumes** (`apps/worker/src/reservations.ts`), logging the count and the USD
  still reserved; a store that cannot be read fails the boot rather than starting with headroom it cannot
  account for. A hold larger than the cap leaves zero headroom, not free headroom. The orchestrator's
  gateway has no per-route cost cap and therefore no hold and no recovery, which is stated in
  `apps/orchestrator/src/main.ts` instead of invented.
- Tests: **37 new**, all offline or against the isolated PostgreSQL — model-gateway
  `src/reservation-holds.test.ts` **17** (order of `open`/provider/`settle`, settle once, reported-failure
  settle, unknown/abort left open, open failure means no provider call and the local reservations returned
  with no fallback, `settle` failure warns and returns the result, no-store unchanged, the streamed path,
  and `recover`'s cap-check-free arithmetic); memory `src/reservation-hold.integration.test.ts` **8**
  (open/list/settle/release, idempotence, unknown id, invalid values refused, schema constraints);
  worker `src/reservations.test.ts` **6** + `src/reservation-holds-wiring.test.ts` **3** +
  `src/reservations.integration.test.ts` **3** (a real restart: a fresh `ProviderCostCaps` recovers open
  holds and reduces `remainingUsd`, while settled and released rows do not, and a hold larger than the cap
  leaves zero).
- Verification: `packages/model-gateway` **165 passed / 9 files**, `packages/memory` **182 passed / 30
  files**, `apps/worker` **287 passed / 35 files**, `apps/orchestrator` **43 passed / 12 files** — every one
  with `--maxWorkers=1 --minWorkers=1`, `NODE_ENV=test`, `NODE_OPTIONS=--max-old-space-size=768`,
  `LIVE_MODEL` unset, and the PostgreSQL/Redis gates open (`BUILDASAAS_INTEGRATION_TESTS=1`), 0 skipped.
  `git diff --check`, `node scripts/verify-docs.mjs`, `corepack pnpm lint` and the whole-tree typecheck and
  build exit 0 (`evidence/durable-holds-2026-11-01/01-commands-and-counts.md`). Five non-vacuity probes
  (hold opened after the provider; unknown outcomes settled; `recover` replaced by the cap-checking
  `reserve`; `settle` without the `status = 'open'` guard; an open failure swallowed) each fail the tests
  that claim the property — logs 10-14 in the same directory.
- Bound: a hold is a **reservation, not an invoice**. It does not settle itself, is not reconciled against
  a provider statement, and is not exactly-once accounting — a process that dies between the provider
  answering and the settle leaves an open row. A **stale open hold conservatively keeps its route's
  headroom reserved** (availability can be lost that way; a bill cannot be inferred from it). This makes the
  per-route **cost** hold durable; the **token** budget is still process-local where the worker configures
  none, embeddings remain outside every reservation, and the store is optional, so a custom gateway can
  ignore the port.
- No commit, push, deployment, publication or paid model call was made.

## 2026-11-01 — stalled-claim worklist paging

- `PostgresRunStore.listStalledEffects(limit, runId?, offset?)` now pages the oldest-first worklist with a
  stable `(claimed_at, run_id, stage_key, effect_key)` order and SQL `OFFSET`. `GET
  /api/recovery/stalled` accepts a non-negative `offset` and returns `nextOffset` (`null` when the page is
  short), so an operator can walk a backlog larger than the 1000-row cap without changing the default
  limit. The `runId` filter and the read-only behavior are unchanged.
- Tests: memory recovery integration **9 passed** (including three claims paged 2 + 1 and an
  out-of-range page), API app **36 passed** (pages, `nextOffset`, invalid offset), typecheck for memory
  and API exit 0 after rebuilding memory's `dist`. No deployment, publication or paid call was made.

## 2026-11-01 — final serial gate after ownership, durable holds and paging

- `node scripts/verify-serial.mjs` (`pnpm verify`) passed at `6771de2`: **27 packages**, build/typecheck/
  lint/docs/diff green, no gated suite skipped. Key counts: runtime **261**, worker **287**,
  model-gateway **165**, memory **182**, API **41**, benchmark acceptance image **8/8**, deployment
  compose **3/3**. Logs and counts: `evidence/verify-serial-2026-11-01/01-final-rerun.md` and
  `verify-final-after-ownership-holds-paging.log`.
- No deployment, publication, provider call or spend was made. The verdict remains **NOT READY** for
  production for the externally blocked and design-scoped items in `08-FINAL-READINESS.md`.

## 2026-11-01 — provider idempotency fence for model calls

- The executor now gives a successfully claimed stage body its claim owner as `StageContext.fenceToken`.
  The built-in agent path derives a stable per-call key from that token plus the role and call index, and
  the gateway route-scopes it (`<key>:<provider>:<model>`) before forwarding it. The OpenAI-compatible
  adapter sends it as `Idempotency-Key` on both buffered and streamed calls; an adapter/provider that does
  not support it ignores the field. A stage retry gets a new claim owner and therefore a new key; the
  gateway's retries within one logical call reuse the same key.
- Tests: model-gateway `src/index.test.ts` **63 passed** (header present/absent), runtime
  `src/agent-path.test.ts` **123 passed** (one unique fence-scoped key per logical call), executor test
  (claim owner reaches the body); typecheck for model-gateway and runtime exit 0. This is a
  per-integration fence for providers that support idempotency, **not** general external fencing and not
  exactly-once; the at-most-once contract and the Anthropic gap are unchanged.

## 2026-11-01 — request-bound stage policy approvals

- The one stage policy approval's operation line now carries a 16-hex fingerprint of the stage key,
  action, resource and a canonicalised params object. `DurableApprovalHandoff.raise` only resumes a
  pending row whose operation list matches exactly, so an approval raised for params A cannot be
  resumed by a redelivery carrying params B; identical params still resume the same question. The
  fingerprint is a non-secret hash, and the human still sees the named action/resource/stage.
- Tests: runtime executor **56 passed** (operation line shape, different params → different question,
  same params → same line; all existing internal-approval and approval tests updated). The full runtime
  and worker suites are re-run in the final gate. No deployment, publication or paid call was made.

## 2026-11-01 — final serial gate after provider fence and approval binding

- `node scripts/verify-serial.mjs` (`pnpm verify`) passed at `735f90b`: **27 packages**,
  build/typecheck/lint/docs/diff green, no gated suite skipped. Runtime **264**, worker **287**,
  model-gateway **167**, memory **182**, API **41**, benchmark acceptance image **8/8**, deployment
  compose **3/3**. Logs: `evidence/verify-serial-2026-11-01/02-final-rerun-fences.md` and
  `verify-final-after-fences.log`.
- An earlier attempt failed on three worker research assertions that still expected the pre-fingerprint
  approval text; they were updated in `735f90b`, the full worker suite was re-run (287 passed), and the
  successful gate followed.
- The verdict remains **NOT READY** for production for the externally blocked and design-scoped items in
  `08-FINAL-READINESS.md`. No deployment, publication, provider call or spend was made.

## 2026-11-01 — final serial gate after the reservation-hold operator API

- `node scripts/verify-serial.mjs` (`pnpm verify`) passed at `cb62d47`: **27 packages**, build/typecheck/
  lint/docs/diff green, no gated suite skipped. Runtime **264**, worker **287**, model-gateway **167**,
  memory **185**, API **51**, contracts **14**, benchmark acceptance image **8/8**, deployment compose
  **3/3**. Logs: `evidence/verify-serial-2026-11-01/03-final-rerun-reservation-admin.md` and
  `verify-final-after-reservation-admin.log`.
- No deployment, publication, provider call or spend was made. The verdict stays **NOT READY** for the
  remaining production/live and design-scoped items in `08-FINAL-READINESS.md`.

## 2026-11-01 — operator API for reservation holds: list, settle, release

- Plan: the written plan in the user's plans directory (operator reservation-hold recovery, 2026-11-01).
  Branch `final-audit`, tip `0bb6d40`, working tree as found. **Nothing committed, pushed, deployed or
  published; no provider was called and nothing was spent** (`LIVE_MODEL` unset throughout). Every change
  below is uncommitted, for the user to commit. Evidence:
  `evidence/reservation-admin-2026-11-01/`.
- **The gap this closes**, stated as it was: a durable hold left `open` by an unknown outcome keeps its
  route's headroom reserved on purpose, and readiness gap 7 said the way to resolve one was to read and
  edit the rows by hand. That is now three routes. `GET /api/model/reservations?status=&limit=&offset=`
  lists the holds (one `open`/`settled`/`released` status, `limit` 1–1000 default 200, non-negative
  `offset`, oldest first, read-only); `POST /api/model/reservations/:id/settle` closes one **open** hold
  with `{actualTokens, actualUsd, evidence:{reference, detail?}}`; `POST /api/model/reservations/:id/release`
  closes one whose attempt never reached the provider, with evidence and **no numbers**. Both act as the
  configured operator and append `model.reservation_settled` / `model.reservation_released` naming the
  hold's id, its route, the actuals (settle) and the evidence reference.
- **The store.** `PostgresReservationStore.list({status?, limit?, offset?})` is the paged read; `listOpen`
  stays unpaged and unchanged because it is the boot-recovery read that reduces headroom, where a page
  would silently under-reserve. Both order by `(created_at, id)`. Status, limit and offset are refused with
  a `RangeError` **before SQL is built** (proved with a pool that fails the test if it is queried).
  `settle`, `release` and `get` are reused untouched, so a hold still leaves `open` at most once.
- **The routes refuse rather than guess.** `404` unknown id (nothing is created), **`409` when the hold
  already left `open`** (numbers untouched, no second audit record), `400` for a body that does not match
  the strict schema (an `actor` in the body is not a settlement; a negative, fractional or non-finite
  number is not an amount; an empty reference is not evidence), `503` on every one of the three routes
  when `ApiDeps.reservations` is absent — "I cannot see the holds" is never "there are none". `503` is
  proved by three assertions, not a doc sentence.
- **One row, never more.** The transition is the store's own `UPDATE … WHERE status = 'open'`; no other
  row is read for update, rewritten or deleted, and the API test asserts a bystander hold is byte-identical
  afterwards. There is no bulk form, no sweep, no expiry, and nothing in the engine calls these routes.
- **Command counts**, Windows 11 / Node 24.15.0 / pnpm 12.6.0, `NODE_ENV=test`,
  `NODE_OPTIONS=--max-old-space-size=768`, one package at a time with `--maxWorkers=1 --minWorkers=1`, the
  PostgreSQL/Redis gates open: `@buildasaas/contracts` **14 passed** (12 → 14); `packages/memory`
  **185 passed / 0 skipped, 30 files** (the hold suite 8 → 10); `apps/api` **51 passed** (41 → 51,
  `app.test.ts` 35 → 45); `apps/worker`'s three reservation suites **12 passed** (the store's existing
  consumer, unchanged). `tsc --noEmit` exit 0 in contracts, memory, API and worker; `git diff --check`
  clean; `node scripts/verify-docs.mjs` OK; `corepack pnpm lint` exit 0. Logs in the evidence directory.
  `pnpm verify` and `verify:db` were **not** run and are not claimed; the affected packages were run
  directly with their gates open.
- **The new tests are not vacuous** — five mechanisms removed, run and restored, one at a time (logs
  07a–07d2): the store's `status` filter (**1 failed / 9**), its `limit`/`offset` (**1 failed / 9**, "expected
  4, received 114"), the settle route's audit append (**1 failed / 50**), the list route's `503` guard
  (**1 failed / 44**, 503 → 500) and the settle/release `503` guards (**1 failed / 44**). Removing the
  route's own `status !== 'open'` pre-check does **not** fail the `409` test, because the store's guard
  refuses the same transition: the property is enforced twice on purpose, and no probe is claimed for it.
- **A pre-existing flake found, named, not repaired.** One full `packages/memory` run failed one assertion
  in the untouched `unknown-usage.integration.test.ts` ("pages newest-first"): that file's first test
  timestamps its row from the **host** clock while the paging test's rows get the **database's** `now()`,
  and in that run the host was ~200 ms ahead, so the earlier row sorted newer. Unrelated to this change;
  the repair is a test with explicit timestamps, outside this plan's scope. The suite's rerun passed
  185/185 and the failed log is kept (`08b-memory-suite-restored.log`).
- Files changed, all uncommitted: `packages/memory/src/reservation-store.ts` and
  `src/reservation-hold.integration.test.ts`; `packages/contracts/src/index.ts` and `src/index.test.ts`;
  `apps/api/src/ports.ts`, `app.ts`, `fakes.ts`, `main.ts` and `app.test.ts`; `docs/API.md`,
  `08-FINAL-READINESS.md` (gap 7), this entry, and the evidence directory.
- What this does **not** establish (`evidence/reservation-admin-2026-11-01/12-what-it-does-not-do.md`):
  a settle or a release is an **operator attestation, not reconciliation** — nothing reads a provider
  statement, so a wrong release hands back headroom that may have been spent; the hold is still a
  **reservation, not an invoice**; the audit entry is appended after the transition rather than in the
  same transaction (the store's `settle` is one guarded statement), so a failure between them leaves a
  closed hold with no record and a `500`; closing a hold is felt by the worker's **next** boot, not by a
  running process's caps; there is no UI, no retention rule and no automatic sweep; and no HTTP request was
  made against a booted `bootstrapApi`, so `main.ts`'s wiring is covered by typecheck and review.
- Next three actions: (1) give the console the read and the two actions, with wording that cannot be
  mistaken for a refund; (2) decide whether the transition and its audit record should be one transaction,
  which means a store method that takes the audit builder the other ports already take; (3) page the read
  with a cursor and let it filter by run, so an operator can start from the run they are investigating.

## 2026-11-03 — operator cancellation control

- Base `91ed0c97f53765567102221700c974dad2bf0252`, branch `final-audit`; existing untracked evidence and handoff preserved. The run detail screen had no cancellation control although the API exposes `POST /api/runs/:id/cancel`. Added a control for pending/running runs, optional reason, authenticated typed client call, clear request-versus-outcome wording, API error display and query refresh. Terminal status remains authoritative; no effects are represented as undone.
- Windows / Node 24.15.0. Before the implementation, `node ../../node_modules/vitest/vitest.mjs run src/App.test.tsx -t 'cancellation' --maxWorkers=1 --minWorkers=1` exited 1: both new tests could not find the missing control (21 filtered). After implementation, the full UI suite `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0: 25 passed, two files, 10.78 s. UI responses and HTTP fetch are fakes; no real running API or browser was exercised.
- `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` and `node ./node_modules/vite/bin/vite.js build` exited 0; the build emitted two upstream Zod/Rollup annotation warnings. An initial typecheck failed due to a test-only unsupported assertion type argument, corrected before the passing run; an initial build command used a nonexistent root Vite path, corrected to the package-local path. Targeted lint and diff checks recorded at the commit checkpoint.
- Remaining: operator recovery and reservation UIs; cancellation behavior on a booted service and real browser; current-tree real-model demonstration; preserved, tracked reproducibility evidence; security and recovery gaps described in readiness. No new provider call, deployment or benchmark was made. Verdict remains NOT READY.

## 2026-11-03 — atomic operator reservation audit

- Base `692d87d`, branch `final-audit`. The pre-change reservation routes changed a hold and then appended its audit record separately; an append failure could leave a closed hold with no record. Added operator-only transaction methods in the PostgreSQL reservation store; each guarded transition and `appendChained` now commit together. The automatic gateway methods retain their previous interface. API routes use the new methods. FA-050 records the finding and limits.
- Windows / Node 24.15.0, isolated audit PostgreSQL database `audit_reservation_atomic_20261103` at 55432. `packages/memory`: `DATABASE_URL=... node ../../node_modules/vitest/vitest.mjs run src/reservation-hold.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 13 passed; tests cover failed audit, invalid event, exactly one event for racing decisions and event-chain validity. Before implementation a new regression exited 1 because the transaction method was absent; it was not a reproduction on the old route.
- `apps/api`: with the same database, `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 53 passed, including one Hono route connected to the real PostgreSQL store (other dependencies fake). Two injected audit errors in the fake-backed route suite produced expected HTTP 500 responses with holds still open. With `DATABASE_URL` absent the new database test reported GATED OFF, 1 skipped, not a pass. Memory/API no-emit typechecks, targeted ESLint and `node scripts/verify-docs.mjs` exited 0. Full repository gate, real browser and new model calls were not run.
- Residuals: an ambiguous database commit acknowledgement requires reading the hold and audit log; operator assertions are not provider reconciliation; closing holds affects running-worker cost headroom only after restart. No production data, deployment, model call or provider billing was touched. The database is retained for local evidence. Next: finish operator recovery/reservation UX; current-tree clean demonstration and honest controlled comparison; address remaining security and reproducibility gaps. Verdict remains NOT READY.

- Follow-up at commit `3c4d1f2`: full memory package suite with the isolated `audit_reservation_atomic_20261103` database and `BUILDASAAS_INTEGRATION_TESTS=1`, `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1`, exited 0: 30 files, 188 tests passed, 29.67 s. This is package-level evidence, not a full repository gate.

## 2026-11-03 — current-revision provider-backed rehearsal

- Code commit `c361162` on `final-audit`; Windows / Node 24.15.0. `corepack pnpm exec turbo run build --filter=@buildasaas/api --filter=@buildasaas/worker --concurrency=2` exited 0, 20 tasks / 7 cached, 48.628 s. The task was the same manually seeded addition fixture, not a clean GitHub clone. Infrastructure: isolated `audit_live_20261103_01` database on audit PostgreSQL 55432, separate Redis `buildasaas-live-redis-20261103` on 56384, API port 18946; sandbox network settings unset.
- First run `audit-live-20261103-58d2a9e7` FAILED after one real DeepSeek planner call: the previous rehearsal script omitted the newly declared internal `egress` action, so policy denied the code stage before its body ran. The failure and six events are preserved in `.audit-live-20261103-01/`. This is a configuration failure, not a successful end-to-end run. Estimated planner cost $0.0013491.
- Second run `audit-live-corrected-20261103-478ba09d` used a fresh run ID and script `.audit-live-20261103-02.mjs`, with `egress` included in the policy action list but `AGENT_PATH_EGRESS` and `SANDBOX_EGRESS_*` absent. It exited 0, status `succeeded`, 9 events, DeepSeek planner/coder and Beam reviewer usage records, generated code and passing independent network-disabled container check. Original workspace-test hash matched. Evidence is in `.audit-live-corrected-20261103-02/`, currently untracked. The grant is broad at the policy layer; use it only in a controlled environment, and do not infer a sandbox network grant from it.
- Corrected run gateway estimates: DeepSeek $0.0015279 (1,109 input / 996 output tokens) and Beam $0.0005559 (593 input / 315 output); combined with the failed attempt $0.0034329. Estimates use configured prices, including a nonzero reviewer estimate for a model named free, and are not provider invoices. The $0.02 estimated route cap is not a guaranteed billing limit. A scan across 15 output files found no supplied key. SQL confirmed failed/succeeded authoritative statuses and 1/1 and 4/4 effects applied with owners, respectively; `PostgresEventLog.verify()` returned valid. No held-out benchmark, deployment, clean-clone run or realistic long-running task was performed. Verdict remains NOT READY.
- Runbook updated to include the required policy action and to distinguish it from sandbox networking. Next: validate from a clean committed clone, address remaining policy scope and UI/recovery gaps, preserve and publish appropriate non-secret evidence only after review, and run a controlled live comparison when its methodology and budget are frozen.

## 2026-11-03 — bearer token removed from event-stream URLs

- Base `adc150b`, `final-audit`; untracked evidence preserved. A regression showed the API accepted its bearer credential as `/api/stream?token=...`; the UI constructed exactly that URL. The test exited 1 before the fix (400 from authenticated request validation instead of 401). This exposes a credential to URL logging, although no actual leak was established. FA-051 records the risk.
- The API now requires the bearer header on the stream as on other protected routes. The UI uses fetch streaming with a header and reconnects from the last complete SSE sequence; 401/403/204 stop reconnects, unmount aborts the read, and oversized lines are bounded. A loopback socket test exercises the real API handler and header-based resume with an in-memory event store. Existing query-token clients must migrate; this compatibility change is documented in `docs/API.md`.
- Windows / Node 24.15.0: complete UI suite `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 29 tests, 15.33 s; parser tests cover fragmented frames, reconnect cursor, auth refusal and abort. API offline suite with `DATABASE_URL` unset exited 0, 53 passed / 1 PostgreSQL integration test skipped, 6.49 s, including the loopback HTTP test. Both UI/API no-emit typechecks, UI Vite build, targeted ESLint and `node scripts/verify-docs.mjs` exited 0; Vite reported two upstream Zod annotation warnings.
- The attempted full API suite with isolated `DATABASE_URL=postgres://audit:audit-only@127.0.0.1:55432/audit_reservation_atomic_20261103` exited 1: 53 passed, PostgreSQL suite failed at setup with `ECONNREFUSED` (1 test did not run). Docker inspection failed because the Docker Desktop Linux daemon pipe was unavailable; no container was started or stopped. This is an environment blocker for database-backed verification, not an API pass. A prior turn ran that test successfully on the previous commit; it was not rerun with a live database for this change.
- Not run: a real browser, reverse proxy, full repository gate, clean-clone reproduction, new provider calls or production deployment. The single operator token remains vulnerable to browser compromise and must be protected in transit and logs. Verdict remains NOT READY. Next: exercise the stream in a real browser and through the intended reverse proxy; restore isolated services and run the full gate; continue authenticated multi-user/project isolation and other readiness gaps.
- After adding a configured-CORS preflight regression for `Last-Event-ID`, the offline API suite was rerun: exit 0, 54 passed / 1 database test skipped, 7.23 s. Targeted ESLint and the documentation gate also exited 0.

## 2026-11-03 — project allowlist scope finding

- At `92364cd`, compiled `apps/api` and ran an in-process Hono diagnostic using `InMemoryControlPlane`: seeded run `foreign-fixture` with `productId=foreign-project`, configured `projectIds=['owned-project']`, and made authenticated requests. `GET /api/runs/foreign-fixture` returned 200 with the foreign product; `GET /api/runs` returned 200 containing the same run. Exit 0. Only fixture data was used, and no production access or effect was attempted.
- FA-052 is OPEN. `API_PROJECT_IDS` is a submission restriction; it is not an authorization boundary for reading or administering existing project state. Corrected the misleading claim in `docs/API.md`, readiness and the source comment. Other endpoints (including event streaming, approvals, recovery and reservations) have not been exhaustively tested for the same class of issue. Do not deploy for mutually untrusted users or projects.
- A full repair requires an authenticated principal and consistent scoped reads, writes, pagination, streaming, global-resource treatment and tests; a patch covering only run reads would leave alternate access paths. User was asked whether the production target is multi-user and where it will run; independent security and correctness work can continue while awaiting that answer. Verdict remains NOT READY.
- Follow-up using a fresh in-memory `foreign-project` fixture: `POST /api/runs/foreign-fixture/cancel` with the operator restricted to `owned-project` returned 202 and created a cancellation intent. This demonstrates an out-of-list control action in the fake-backed API, not a real-world cancellation. FA-052 remains OPEN.

## 2026-11-03 — capped model pricing and multi-worker budget finding

- Base `4ee68d5` on `final-audit`. In an offline regression a capped unpriced model was invoked using a different model's rate, and its fake response was reported at zero cost. The test exited 1 before the fix because the call resolved instead of rejecting. A second regression showed `upperBoundCost` estimated $2 instead of $9 per million when cached-input rate was the highest. Both issues are recorded as FA-053.
- Capped gateway requests now require an exact provider/model price and refuse before provider invocation or durable hold creation when it is missing. The estimate uses the maximum of configured input, output and cached-input rates. Normal and streamed calls, the shared worker gateway, and an unpriced custom worker model are covered with fake transports. Capped custom model configurations previously relying on fallback pricing must now supply exact rates. Uncapped unpriced calls still compute zero; estimates are not provider invoices or hard billing guarantees.
- Windows / Node 24.15.0: `packages/model-gateway`: `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 170 passed, 9 files, 10.44 s; package build/no-emit typecheck exited 0. `apps/worker`: `node ../../node_modules/vitest/vitest.mjs run src/reservation-holds-wiring.test.ts src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 66 passed, 2.14 s. Its first run exited 1 because a pre-existing custom-model fixture had no exact price; after adding fixture pricing, the rerun passed. Worker no-emit typecheck, targeted ESLint and documentation gate exited 0. No live provider or database was used.
- A separate in-process diagnostic constructed two independent worker gateway instances with the same $0.0002 route cap and fake transport. Each accepted a call estimated at $0.00018; the total was $0.00036. The cap is per instance, not shared across workers, and boot recovery reapplies open holds rather than reconstructing settled spend. FA-054 remains OPEN. No paid call was made. Full repository verification, database integration and multi-process failure testing remain NOT RUN; Docker Desktop was unavailable in the preceding turn. Verdict remains NOT READY.
- Follow-up at `5b87ed2`: the full worker suite with `DATABASE_URL`, `REDIS_URL`, `LIVE_MODEL` and `SANDBOX_DOCKER` unset exited 0: 222 passed / 66 service-gated tests skipped, 22 passed / 13 skipped files, 32.25 s. The skipped integration tests are not passes. No real model was invoked.

## 2026-11-03 — model outbound DNS and redirect hardening

- Base `0d1e3a0`, branch `final-audit`. The existing model URL guard inspected only the initial host. In a controlled two-server loopback fixture, a host explicitly allowed as `localhost` redirected to `127.0.0.1`, outside the allowlist, and the original transport followed it and returned 200. The pre-fix test exited 1. A separate local diagnostic found `https://localhost./` accepted even though `dns.lookup('localhost.')` returned loopback, and `https://[fe90::1]/` accepted; no internal service or sensitive resource was contacted. FA-055 records the scope.
- `packages/model-gateway/src/transport.ts` now returns redirects instead of following them, and an Undici connector validates the DNS answers it supplies directly to the socket. Mixed public/private answers fail closed; the explicit localhost development exception only permits loopback resolution. Literal and DNS host checks include the full IPv6 link-local range, expanded IPv6 normalization, trailing-dot localhost and 100.64.0.0/10 shared-address space. The address rules are not a complete special-use registry or network firewall. Custom transports can bypass the guard; the separate research fetcher still has a DNS-rebinding gap. Providers requiring redirects need a final URL configured.
- Windows / Node 24.15.0: full model-gateway `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 175 passed / 9 files, 11.51 s; package TypeScript build/no-emit and targeted ESLint exited 0. Security tests include injected DNS, a real loopback redirect, a loopback connection counter and the existing slow-response timeout. Research full suite exited 0, 60 passed / 7 files, 3.98 s, after rebuilding the shared gateway. An unauthenticated read-only request to the configured Command Code models endpoint through the hardened transport returned HTTP 200; no model, key or billing was involved. The pre-fix targeted suite failed 2 tests as expected. Documentation gate and diff check recorded at commit.
- Not run: full repository gate, database/Redis integration, a new model-backed task, all special-purpose IP ranges, malicious proxy or production deployment. Docker Desktop was unavailable in the prior turn; no service was started or stopped. Verdict remains NOT READY. Next: design comprehensive authenticated project isolation (FA-052) and a genuinely shared budget (FA-054), close the research DNS time-of-check/time-of-use gap, and run isolated service and clean-environment verification.

## 2026-11-03 — research connection DNS validation

- Base `70513d2`, `final-audit`. The research fetcher validated a DNS answer before calling a separate fetch implementation which could resolve again; its own source documented this rebinding window. An offline regression expecting a guarded dispatcher failed on the original implementation. This was structural evidence, not a demonstrated exploit against an actual remote service.
- The default fetch path now uses the same Undici version as a guarded per-hop dispatcher, validates addresses handed to the socket, and rechecks request policy after the connection lookup. Existing manual redirect checks, content limits and the initial DNS/policy checks remain. Dispatchers are closed after response handling. Custom `fetchImpl` can ignore the dispatcher and is not an isolation guarantee; the address classifier is not a complete network firewall.
- The first implementation used Node's built-in fetch with the separately installed Undici 8 dispatcher. Two new tests failed before any connection lookup; a diagnostic showed `invalid onRequestStart method`. The fix uses the matching Undici fetch implementation instead. Windows / Node 24.15.0: full research suite `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 64 passed / 7 files, 5.97 s, including changing fake DNS before a loopback socket, a policy change during lookup, a real local HTTP response and body truncation. Full model-gateway suite exited 0, 175 passed / 9 files, 11.01 s. Gateway/research TypeScript build and no-emit checks and targeted ESLint exited 0. The final built research client made one unauthenticated read-only GET to `https://api.commandcode.ai/provider/v1/models`, HTTP 200 with application/json; no key, model call or billing was involved.
- The security test does not establish behavior with a malicious external DNS server, a production reverse proxy or arbitrary custom fetchers. Full repository gate and database/Redis integration were not run; Docker was unavailable in the prior turn. Project authorization (FA-052), shared budget (FA-054), production identity and deployment remain open. Verdict remains NOT READY.
- Follow-up at `484708c`: worker `node ../../node_modules/vitest/vitest.mjs run src/research-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 64 passed, 3.37 s, using fake model/provider paths; targeted ESLint exited 0. This does not establish a full live research run.

## 2026-11-03 — durable reservation precision

- Base `1c422ef`, branch `final-audit`. Started a new local PostgreSQL 18 fixture cluster in `.audit-isolated-pg18-20261103` on loopback port 55435; it is separate from the existing Windows PostgreSQL processes. PostgreSQL's `numeric(12,6)` converted $0.0000004 to zero. With migration `0025` on the isolated fixture, `node ../../node_modules/vitest/vitest.mjs run src/reservation-hold.integration.test.ts -t 'preserves sub-micro-dollar' --maxWorkers=1 --minWorkers=1` exited 1 (0 instead of 0.0000004). With migration `0024` on a separate pre-fix fixture database, the corresponding `unknown-usage.integration.test.ts -t 'preserves a sub-micro-dollar'` exited 1 for the same reason. No production database was altered.
- Added additive migration `0026_model_reservation_precision`, widening the reservation's estimated/actual USD and the unknown-usage estimated USD to unconstrained `numeric`. Existing stored values remain, but previous rounding is irreversible without outside evidence. The DDL requires table locks and has not been applied to any production database. The provider billing, cross-worker budget and token-estimation problems remain open.
- Windows / Node 24.15.0 / isolated PostgreSQL 18 at `127.0.0.1:55435`, database `precision_after`: `node ../../node_modules/vitest/vitest.mjs run src/reservation-hold.integration.test.ts src/unknown-usage.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 19 passed / 2 files, 2.51 s. It executed actual migration SQL for `0024`, `0025`, and `0026`; unrelated migration IDs were pre-marked and minimal event-log tables were manually created because this local PostgreSQL lacks pgvector. This is not evidence the complete migration chain passes. Legacy fixture amounts 1.234567, 0.765432 and 0.123456 survived, and schema inspection showed all three columns as unconstrained numeric. Memory no-emit typecheck, targeted lint and docs/diff checks were run; see checkpoint.
- The cluster is test-only; cleanup and data retention are handled separately without touching existing services. Not run: full pgvector migration chain, Redis/worker end-to-end integration, multi-worker budget enforcement, a live provider call or production migration. Verdict remains NOT READY. Next: verify the complete chain with isolated pgvector infrastructure and design a shared budget with explicit scope and reset semantics; continue project authorization (FA-052).
- After verification, `pg_ctl status` identified the new fixture directory and loopback port 55435; `pg_ctl stop -m fast -w` exited 0 for that cluster only. The fixture database files remain in `.audit-isolated-pg18-20261103`; the existing PostgreSQL service was not stopped. This local cluster is not configured as a production service.

## 2026-11-04 — translated-address outbound checks

- Base `c753306`, branch `final-audit`. Before the fix, `node ../../node_modules/vitest/vitest.mjs run src/security.test.ts -t 'non-global|translated private' --maxWorkers=1 --minWorkers=1` exited 1: two failed / 21 filtered. Offline fixtures showed an IPv4 benchmarking address accepted as a URL and a NAT64-form address carrying a private IPv4 address returned by the guarded fake DNS lookup. A preceding sandboxed Vitest attempt failed to load its config due to filesystem access; it did not execute tests. No actual translated network was contacted.
- Expanded the shared classifier used by the default model and research transports, including IPv4 checks for well-known NAT64 and 6to4 embedded destinations, and several non-global ranges. The conservative `192.0.0.0/24` block includes public anycast exceptions and can break an endpoint using them. Static classification is not a complete network firewall, and configured custom transports and unusual routing remain outside its guarantee. See FA-058.
- Windows / Node 24.15.0: targeted regression exited 0, 2 passed / 21 filtered; full model-gateway `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 177 passed / 9 files, 14.42 s. Gateway TypeScript build and no-emit check and targeted ESLint exited 0. After rebuilding the gateway, full research suite with the same Vitest arguments exited 0, 64 passed / 7 files, 4.93 s. The test suites use fixtures and local sockets; no model call or translated network was used.
- Not run: a current-tree provider-backed demonstration, full repository gate, real NAT64/6to4 routing, clean-environment migration chain, production deployment, or multi-user/multi-worker enforcement. Readiness remains NOT READY. Next: resolve FA-052 project authorization and FA-054 shared budget semantics, and verify the migration chain with isolated pgvector infrastructure.

## 2026-11-04 — reject invalid in-process budget values

- Base `b74dd79`, branch `final-audit`. Direct fixtures showed that `TokenBudget` accepted a non-finite ceiling and `ProviderCostCaps.release` accepted a non-finite release, making the cap comparison unsafe. The targeted command `node ../../node_modules/vitest/vitest.mjs run src/security.test.ts -t 'non-finite or negative token ceiling|invalid release corrupt' --maxWorkers=1 --minWorkers=1` exited 1: 2 failed / 23 filtered before the fix. This is a library-input issue; no ordinary worker path or actual overspend was demonstrated.
- Added finite/non-negative checks at construction and before release mutates the budget. Windows / Node 24.15.0: full gateway `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 179 passed / 9 files, 10.06 s; gateway no-emit typecheck, targeted ESLint, and documentation check exited 0. No provider or database was contacted. The limits are still process-local estimates; FA-054 remains open.
- Docker client 29.8.1 reported no running engine; WSL reports `docker-desktop` stopped. Starting Docker Desktop was deferred because existing restart-policy workloads could start with it. No fresh live run, pgvector migration chain, or benchmark was performed. Next: safely obtain isolated Docker infrastructure, implement authenticated project isolation, and decide and implement shared budget scope/reset semantics.
- The readiness report's older evidence table and numbered gaps are now explicitly dated as historical; obsolete statements about no later paid calls and no cancellation UI were corrected. Its overall verdict remains NOT READY. `node scripts/verify-docs.mjs` and `git diff --check` exited 0.

## 2026-11-04 — unpriced model cost is unknown

- Base `810786f`, branch `final-audit`. Fake provider/store regression `node ../../node_modules/vitest/vitest.mjs run src/reservation-holds.test.ts -t 'unpriced usage|explicit zero model price' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: 1 failed, 1 passed, 17 filtered. The unpriced completion reported zero and settled its hold as zero. No model or billing service was called.
- `computeCost`, completion and ledger values now permit `null` for unknown price; an unpriced hold remains open. Cache hits still cost zero themselves, while savings on an unpriced original are unknown and trace consumers can inspect `cache.saved_usd_known`. Worker events preserve token counts and unknown cost; the UI reports the unknown cost. The benchmark refuses unpriced entries and continues to disclose unknown-usage attempts separately. This is a public type change; consumers must handle null. Existing historical zero records are unchanged, and configured rates are estimates, not provider bills. See FA-060.
- Windows / Node 24.15.0: full gateway suite exited 0, 183 passed / 9 files, 15.91 s; after adding a trace flag, gateway `node ../../node_modules/vitest/vitest.mjs run src/reservation-holds.test.ts src/index.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 86 passed / 2 files, 2.10 s. Worker `src/agent-path.test.ts src/reservation-holds-wiring.test.ts` exited 0, 67 passed / 2 files, 6.04 s; control UI suite exited 0, 30 passed / 3 files, 22.06 s. Benchmark `src/live-executor.test.ts src/large-repo.test.ts src/pass-accounting.test.ts` exited 0, 94 passed / 3 files, 25.15 s. These use fixtures and fakes, not a live provider comparison.
- `corepack pnpm exec turbo run build typecheck --concurrency=2` first exited 1 because benchmark types assumed numeric costs; after the benchmark correction it exited 0, 54 tasks / 41 cached, 53.179 s. A later trace flag was separately gateway-typechecked. Targeted ESLint and docs checks were run; see commit checkpoint. Docker, full database integration and a current-revision live task remain untested. FA-052 and FA-054 remain open; verdict NOT READY.

## 2026-11-04 — honest partial cost display

- Base `c4db6a0`, branch `final-audit`. `node ../../node_modules/vitest/vitest.mjs run src/App.test.tsx -t 'reported tokens even when|labels partial costs' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: two fake-event regressions failed / 23 filtered. An entirely unknown cost displayed `$0.00`, and a positive $0.0000004 estimate displayed `$0.0000`, including stage/specialist totals.
- The UI now shows `Unknown` or a known subtotal `+ unknown` at each level, labels amounts as estimates, displays tiny positive amounts as `<$0.000001`, and treats non-finite/negative costs as unknown. It states that failed attempts or missing events may be absent. This does not restore historic unpriced calls already recorded as zero or establish provider billing. See FA-061.
- Windows / Node 24.15.0: full control UI `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 32 passed / 3 files, 22.91 s; UI no-emit typecheck, targeted ESLint, Vite build and docs check exited 0. Vite reported two upstream Zod annotation warnings. `git diff --check` initially exposed unintended CRLF changes in one file; normalization restored a focused diff and the check passed. Tests used fake events, not a real browser/API. No live provider, benchmark or infrastructure was run. Verdict remains NOT READY.

## 2026-11-04 — refuse unquantified holds on newly capped routes

- Base `d15469c`, branch `final-audit`. Before the fix, `node ../../node_modules/vitest/vitest.mjs run src/reservations.test.ts --maxWorkers=1 --minWorkers=1` exited 1: 2 failed / 6 passed. Fake recovery accepted a newly capped route with an open hold whose USD estimate was null, and also reported an uncapped route's hold as recovered even though the cap object ignored it.
- Recovery now validates all open holds before mutating in-process caps, refusing boot for a capped route with an unquantified hold. Operators must investigate and resolve such holds; uncapped routes remain skipped and are reported correctly. This does not reconstruct settled spend, coordinate workers, or turn estimates into provider invoices. See FA-062 and FA-054.
- Windows / Node 24.15.0: targeted fake recovery and gateway wiring `node ../../node_modules/vitest/vitest.mjs run src/reservations.test.ts src/reservation-holds-wiring.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 12 passed / 2 files, 5.71 s. With `BUILDASAAS_INTEGRATION_TESTS=1` and a loopback PostgreSQL 18 fixture on 55435, `node ../../node_modules/vitest/vitest.mjs run src/reservations.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 4 passed / 1 file, 2.42 s. It uses the retained `precision_after` fixture with unrelated migrations premarked and a minimal schema; it is not a full migration-chain or production-worker test. Worker no-emit typecheck and targeted ESLint exited 0. The previously created fixture cluster was positively identified and stopped; its data remains. No other database or provider was touched.
- Remaining priorities: shared multi-worker budget policy and implementation, project authorization (FA-052), full isolated migration chain and current-revision live demonstration. Verdict NOT READY.

## 2026-11-04 — limited project-scoped API mode

- Base `41fc7d1`, branch `final-audit`. Before the change, `node ../../node_modules/vitest/vitest.mjs run src/project-scope.test.ts --maxWorkers=1 --minWorkers=1` exited 1: 3 failed. Fake API fixtures showed that the proposed scoped setting was ignored, a foreign run was returned before an owned one under `limit=1`, and the global stream remained available.
- Added explicit `API_ACCESS_SCOPE=project`, which requires a nonempty server-configured `API_PROJECT_IDS`. The run list filters `product_id` in PostgreSQL before `LIMIT`; run detail, events, approvals and cancellation check the stored project and hide foreign or unscoped runs. Global controls, event streaming and unlisted routes deny by default. The default `operator` mode remains the existing globally privileged single-token API. This is a limited per-instance boundary; it does not provide per-user authentication, project-scoped global controls, a complete control UI, database isolation or verified worker/sandbox tenant isolation. FA-052 remains open.
- Windows / Node 24.15.0: fake API regressions passed, 3 tests. Against the isolated PostgreSQL 18 fixture on loopback 55435, `node ../../node_modules/vitest/vitest.mjs run src/project-scope.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 1 passed, 7.15 s. It uses a connection-local temporary `run` table and exercises the actual SQL and API handler, not the full migration chain or running server. The fixture was identified, stopped and its existing data preserved.
- With `DATABASE_URL` empty, full API `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 57 passed / 2 skipped (the project-scope database test and the separate reservation database test), 16.80 s; the former was run separately as above. Memory `src/run-store.test.ts` exited 0, 15 passed, 0.80 s. Memory/API TypeScript builds, targeted ESLint, documentation verification and diff check exited 0. No live provider, production deployment, real reverse proxy, full worker or browser was tested. Verdict remains NOT READY; next priorities are full authenticated project isolation and shared budgets, and the current-revision live demonstration.

## 2026-11-04 — project-scoped approval decisions

- Base `49af135`, branch `final-audit`. Project mode previously denied the approval inbox and all decisions; a fake API test expecting scoped approval access exited 1 before the change, 1 failed / 3 filtered. It inserted 205 foreign approvals before owned approvals to exercise filtering ahead of the inbox limit.
- The inbox now scopes in SQL before `LIMIT`; the API checks the approval's run, applies existing role checks, and passes the configured project set into the transactional update, which rechecks and locks the matching run row. Foreign approvals return 404. Fake tests cover denied roles and a simulated ownership change before the write; the global stream and other global controls remain denied. Default operator mode stays unrestricted. This remains one configured principal per API instance, not full tenant isolation.
- Windows / Node 24.15.0: `src/project-scope.test.ts` exited 0, 5 passed. Against isolated PostgreSQL 18 at loopback 55435, `src/project-scope.integration.test.ts` exited 0, 2 passed / 1 file, 3.82 s; it used connection-local temporary tables and checked SQL filtering, rejection of a direct foreign store decision, a successful owned API decision and its audit event. Concurrent ownership changes in separate database sessions, full migrations and a running server were not tested. Full API suite with database URL empty exited 0, 59 passed / 3 skipped (including both scoped database tests), 17.35 s; those two were executed separately above. Memory/API typechecks and targeted lint were run; see checkpoint.
- An earlier execution of the PostgreSQL test exited 1 when a January fixture approval was decided in November: PostgreSQL raised `integer out of range` computing approval latency. This independently confirmed FA-063; recent timestamps were then used to isolate the scoped authorization test. Fixing the overflow and re-running its regression is the next priority. FA-052 and FA-054 remain open; verdict NOT READY.

## 2026-11-04 — long approval latency

- Base `bfc50fe`, branch `final-audit`. The earlier API fixture returned HTTP 500 with PostgreSQL `integer out of range` for an approval older than the 32-bit millisecond limit (FA-063). A targeted follow-up test initially exited 1 because migration `0027_approval_latency_bigint` did not exist; that failure alone does not reproduce the old overflow, which was observed separately above.
- Added migration `0027_approval_latency_bigint`, updated the decision SQL and convert PostgreSQL bigint strings to safe JavaScript integers. On the isolated PostgreSQL 18 fixture at 55435, `node ../../node_modules/vitest/vitest.mjs run src/project-scope.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 3 passed / 1 file, 8.23 s. Its connection-local temporary tables received the real `0027` SQL; a stored value 42 survived, a 59-day wait read as 5,097,600,000 ms, an unsafe bigint was rejected, and a 40-day-old approval returned a numeric latency through the API. The fixture was positively identified and stopped; retained data was not deleted.
- This was not a full migration-chain or mixed-version rollout test. Migration DDL takes a table lock; migrations run at service boot, and older services expect integer values from the driver, so stop old approval readers before applying it. Rollback needs a plan for values outside 32-bit range. No production database was changed. Memory build, API typecheck and targeted lint were run; documentation and diff checks are recorded at the checkpoint. Verdict remains NOT READY; project isolation, shared budgets and live verification remain open.

## 2026-11-04 — cancellation authorization at the transaction

- Base `dd82dbb`, branch `final-audit`. A simulated ownership change after the API read and before its cancellation write returned 202 and created an intent. `node ../../node_modules/vitest/vitest.mjs run src/project-scope.test.ts -t 'does not cancel a run' --maxWorkers=1 --minWorkers=1` exited 1: 1 failed / 5 filtered. No ordinary run ownership update path was demonstrated; the fixture models a privileged database change or custom mutable store. See FA-064.
- Scoped cancellation now passes the server's project set into the store's row-locking transaction; a foreign or unscoped row returns missing. Fake scoped tests exited 0, 6 passed; memory `src/run-store.test.ts` exited 0, 15 passed. Against isolated PostgreSQL 18 on loopback 55435, `src/project-scope.integration.test.ts` exited 0, 4 passed / 1 file, 8.09 s, using temporary tables. It checked a direct foreign cancellation, owned cancellation and audit event, as well as prior scope and migration cases. The fixture was identified and stopped, preserving data. Separate-session races, full migrations and a running worker remain untested.
- With `DATABASE_URL` empty, the full API suite exited 0, 60 passed / 5 skipped, 47.92 s. Four scoped database tests were run separately above; the reservation database test was skipped. Memory build, API typecheck, targeted lint, docs verification and diff check exited 0. FA-052 and FA-054 remain open; verdict NOT READY. No production database or provider was touched.

## 2026-11-04 — project ID on research requests

- Base `8d6d9ed`, branch `final-audit`. The research mode did not show a product field although project-scoped submission requires one. `node ../../node_modules/vitest/vitest.mjs run src/App.test.tsx -t 'submits research with its product' --maxWorkers=1 --minWorkers=1` exited 1 before the fix, 1 failed / 26 filtered. No real API was called.
- Added the existing product input to research mode. Full UI suite exited 0, 33 passed / 3 files, 39.83 s; UI no-emit typecheck and targeted ESLint exited 0. The test checks the submitted fake-client payload, not a live research run. Project-mode live streaming remains unavailable; FA-052 and FA-054 stay open. Verdict NOT READY.

## 2026-11-04 — UI refresh without a live event stream

- Base `ff0a865`, branch `final-audit`. Project mode denies the global stream. `node ../../node_modules/vitest/vitest.mjs run src/api/useEventStream.test.tsx --maxWorkers=1 --minWorkers=1` exited 1 before the change: a fake-timer test saw no second run read after 15 seconds without stream support. This was a UI fixture, not a real browser/API experiment.
- Added 15-second active-query refresh while the stream is not live, excluding queries whose last error was 403. Polling stops on unmount or when live streaming resumes. Tests cover unsupported streaming, a 403 stream with a forbidden control and a live stream. Browser scheduling or network problems may delay updates, intermediate transitions can be missed, and a permission change after a 403 may require a remount or session refresh. See FA-066.
- Windows / Node 24.15.0: full UI suite exited 0, 36 passed / 4 files, 18.14 s; after a test typing correction, UI no-emit typecheck, targeted ESLint and Vite build exited 0. Vite emitted two upstream Zod annotation warnings. Tests use mocks and fake timers; no provider or production service was contacted. FA-052 and FA-054 remain open; verdict NOT READY.

## 2026-11-04 — preserve decided approvals on duplicate writes

- Base `eb319a6`, branch `final-audit`. On isolated PostgreSQL temporary tables, a fixture denied an approval, then called `PostgresApprovalStore.record` with its earlier pending snapshot. The targeted regression exited 1: the stored `outcome` and `actor` were null rather than the recorded denial. A first version of the regression also showed the duplicate write resolved without an error. No actual API/model exploit or production data was involved.
- `record` now inserts only and refuses a duplicate ID. Decisions use the guarded `decide` transition. The previous persistence test's update-via-`record` was changed to use `decide`; clients relying on upsert must also change. A PostgreSQL fixture test covers creation, duplicate pending creation, stale and conflicting duplicate writes, the preserved denial and its single audit event. Direct privileged writes, already-decided inserts and concurrent distinct approval IDs remain outside this fix. See FA-067.
- Windows / Node 24.15.0: isolated PostgreSQL 18 at 55435, `node ../../node_modules/vitest/vitest.mjs run src/project-scope.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 5 passed / 1 file, 2.96 s, using temporary tables. Worker `src/approval-handoff.test.ts` exited 0, 5 passed, 0.63 s; memory build, API/worker typechecks and targeted ESLint exited 0. The fixture was identified and stopped; retained data was preserved. Full migration-chain, real worker and production deployment tests were not run. FA-052 and FA-054 remain open; verdict NOT READY.

## 2026-11-04 — concurrent pending approval creation

- Base `a18f2bd`, branch `final-audit`. Before the fix, in `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/approval-handoff.test.ts -t 'shares one pending approval' --maxWorkers=1 --minWorkers=1` exited 1: one failed / five filtered. Two concurrent in-memory handoffs generated different pending IDs. The runtime raises approval before its effect claim; this reproduces duplicate questions, not duplicate effects.
- Added a PostgreSQL transaction-scoped advisory lock around matching and inserting an exact pending request, and reject reuse when its allowed roles are broader than the proposed roles. The worker now calls this atomic store method. Old or custom writers do not participate; existing duplicates remain, announcement is a separate write, and stopping a shared waiter can deny the row for another. See FA-068 and rollout notes.
- Windows / Node 24.15.0: worker `node ../../node_modules/vitest/vitest.mjs run src/approval-handoff.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 6 passed / 1 file, 0.35 s reported. Memory no-emit typecheck exited 0 (1.83 s), memory build exited 0 (1.93 s), worker no-emit typecheck exited 0 (2.16 s), and targeted ESLint on the four changed TypeScript files exited 0 (7.49 s). The database test without opt-in was explicitly skipped: combined offline command exited 0, 6 passed / 2 skipped, 0.98 s. No skip counts as a database pass.
- On the specifically identified isolated PostgreSQL 18 cluster at `127.0.0.1:55435`, created the previously absent database `audit_approval_concurrency_20261104_a18f`. With `BUILDASAAS_APPROVAL_CONCURRENCY_FIXTURE=1` and `DATABASE_URL=postgres://audit_fixture@127.0.0.1:55435/audit_approval_concurrency_20261104_a18f?application_name=audit_approval_concurrency`, worker `node ../../node_modules/vitest/vitest.mjs run src/approval-concurrency.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 2 passed / 1 file, 0.91 s; after adding the unrestricted-proposal case it exited 0 again, 2 passed, 0.99 s. It applied only actual migrations 0003 and 0027, not the full migration chain; observed two database sessions waiting on the lock; checked one pending row and the role and different-operation cases. The dedicated database and fixture data were retained. The cluster was positively identified by data directory and port, then stopped; no production database or live model was used.
- Current readiness remains NOT READY: shared multi-worker budget enforcement (FA-054), complete project isolation (FA-052), full clean migration chain with pgvector, and a current-revision end-to-end demonstration remain unverified or unresolved. Next: inspect shared budget design and feasible bounded repair; establish isolated infrastructure without affecting other workloads; run the clean setup and genuine live path when available.

## 2026-11-04 — model budget configuration clarification

- At `126f38f`, inspected `ProviderCostCaps`, the worker gateway wiring and `recoverOpenHolds` against FA-054. The code tracks each `provider|model` route in process memory, shares that instance between the worker's roles and subsystems, and restores open holds only. Separate workers can each consume the cap, and settled spend is not restored on restart. A shared cap needs explicit accounting scope, atomic database reservation and settlement, crash handling and tests; this documentation correction does not implement it.
- Corrected `.env.example`, the caching configuration reference and a worker wiring comment that could suggest a per-provider or restart-safe ceiling. No application behavior, provider, database or model was changed or invoked. Documentation verification and diff check are recorded at the checkpoint. Verdict remains NOT READY; FA-054 and FA-052 remain open.

## 2026-11-04 — worker regression checkpoint

- At `9768fcb`, branch `final-audit`, Windows / Node 24.15.0, with no database or Redis configuration supplied, `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 0 in 23.55 s: 226 passed and 69 skipped across 22 passed and 14 skipped files. Database, queue and fixture-gated checks were skipped; the two approval concurrency cases were separately executed on PostgreSQL as recorded above. No live provider was used. This is not an end-to-end pass.
- Next: design and verify shared budget semantics, complete project isolation, and run a current-revision clean-infrastructure live demonstration. The existing approval fix requires the rollout and residual precautions in FA-068; readiness remains NOT READY.

## 2026-11-04 — consistent shared approval timeout

- Base `12bfb32`, branch `final-audit`. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/approval-handoff.test.ts -t 'same timeout outcome' --maxWorkers=1 --minWorkers=1` exited 1: one failed / six filtered. Two in-memory waiters sharing a pending row saw different outcomes because the timeout writer persisted `denied` and returned `escalated`.
- Timeout now persists and audits `escalated`; the caller sees that same outcome, while worker shutdown still records denial. A missing record or a timeout race with no settled row throws explicitly. External decision contracts still exclude escalation. Historical timeout rows are unchanged, older workers need coordinated replacement, and FA-068's shared shutdown and separate raised-event limitations remain. See FA-069.
- Windows / Node 24.15.0: worker `node ../../node_modules/vitest/vitest.mjs run src/approval-handoff.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 9 passed / 1 file, 0.37 s; after adding the lost-update regression it exited 0, 10 passed, 0.37 s. Contracts `node ../../node_modules/vitest/vitest.mjs run src/index.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 14 passed / 1 file, 0.58 s; its existing schema test refuses external `escalated` decisions. Memory build, worker and API no-emit typechecks, targeted ESLint, docs verification and diff check exited 0.
- On the retained isolated PostgreSQL 18 fixture at `127.0.0.1:55435`, `BUILDASAAS_APPROVAL_CONCURRENCY_FIXTURE=1` with `DATABASE_URL=postgres://audit_fixture@127.0.0.1:55435/audit_approval_concurrency_20261104_a18f?application_name=audit_approval_concurrency`, worker `node ../../node_modules/vitest/vitest.mjs run src/approval-concurrency.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 3 passed / 1 file, 0.87 s. Two handoffs shared a row; the row, both outcomes and the single transactional event were `escalated`. The test used migrations 0003 and 0027 plus minimal `run` and event tables, not the complete migration chain. The identified fixture cluster was stopped and its data retained. No real worker processes, provider or production service were used. Verdict remains NOT READY; FA-052 and FA-054 remain open.
- At `6b05d3b`, added an API-level regression for the widened internal store type. In `apps/api`, `node ../../node_modules/vitest/vitest.mjs run src/app.test.ts -t 'externally submitted escalation' --maxWorkers=1 --minWorkers=1` exited 0, one passed / 47 filtered, 2.55 s; the fake-backed HTTP handler returned 400 and left the row pending with no audit event. Targeted ESLint and diff check exited 0. This is not a running-server or real-database API test.

## 2026-11-04 — atomic approval creation and event

- Base `9a743fe`, branch `final-audit`. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/approval-handoff.test.ts -t 'does not leave a pending approval' --maxWorkers=1 --minWorkers=1` exited 1, one failed / ten filtered: the simulated event-sink failure left one pending approval. The first PostgreSQL test for the new audit callback also failed before the fix because the old method ignored that extra callback; it was not itself a reproduction of an actual event-insert failure.
- The PostgreSQL pending-creation transaction now appends the raised event before commit. Worker-created rows and events commit or roll back together; optional webhook notification follows the commit and is best effort. Existing unannounced rows are not backfilled; old and custom writers can bypass the callback; shared waiter shutdown remains open. See FA-070 and deployment notes.
- Windows / Node 24.15.0: worker `node ../../node_modules/vitest/vitest.mjs run src/approval-handoff.test.ts src/notifier.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 18 passed / 2 files, 0.69 s; adding `src/main.test.ts` to that command exited 0, 21 passed / 3 files, 2.79 s. Both emitted an expected warning from the simulated failed notifier. Memory build, worker no-emit typecheck, targeted ESLint, docs verification and diff check exited 0. An initial lint run failed on the fake test method and a subsequent one on its rejection type; both were corrected and the final run passed.
- With the retained isolated PostgreSQL 18 fixture at `127.0.0.1:55435`, `BUILDASAAS_APPROVAL_CONCURRENCY_FIXTURE=1` and `DATABASE_URL=postgres://audit_fixture@127.0.0.1:55435/audit_approval_concurrency_20261104_a18f?application_name=audit_approval_concurrency`, worker `node ../../node_modules/vitest/vitest.mjs run src/approval-concurrency.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 5 passed / 1 file, 0.97 s. It checked rollback on an event-builder exception and an actual event insert failure, then successful retry and single-event reuse. The fixture uses only migrations 0003 and 0027 plus minimal run/event tables. The identified cluster was stopped and its data retained; no real worker/queue, webhook, model or production database was used.
- Docker CLI reported an unavailable engine pipe, so a current-revision isolated Docker demonstration remains NOT RUN. FA-052, FA-054 and the full migration chain remain open; verdict NOT READY. Next: shared budget design and enforcement, full project isolation, and a reproducible current-revision demonstration.

## 2026-11-04 — streaming token-budget refusal

- Base `7fa58f4`, branch `final-audit`. Initially investigated per-route cost-cap fallback: two new fake-provider tests failed because fallback ran, but the existing suite explicitly specifies this behavior for independently configured routes. An exploratory change that stopped all such fallback caused four existing gateway tests to fail; it was not retained. Do not treat the intended per-route fallback as a confirmed defect.
- Confirmed the narrower call-wide token-budget issue: in `packages/model-gateway`, `node ../../node_modules/vitest/vitest.mjs run src/reservation-holds.test.ts -t 'stops a stream when the shared token budget refuses' --maxWorkers=1 --minWorkers=1` exited 1, one failed / 21 filtered. With a zero token budget and fake providers, the stream raised `AllProvidersFailedError` after checking fallback routes rather than the `BudgetExceededError` emitted by the budget. No provider was invoked in this reproduction.
- The streaming path now reserves its call-wide token budget outside the fallback catch. The regression checks the error type, absence of provider calls and that no second route guard runs. Another test confirms that a first attempt with unknown usage retains its token reservation and a subsequent attempt is refused. Per-route cost-cap fallback is unchanged. See FA-071; shared cross-worker USD budgets remain open as FA-054.
- Windows / Node 24.15.0: after the correction, `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` in `packages/model-gateway` exited 0, 184 passed / 9 files, 9.14 s. After adding the unknown-usage regression, `node ../../node_modules/vitest/vitest.mjs run src/reservation-holds.test.ts src/stream.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 42 passed / 2 files, 1.11 s. Gateway no-emit typecheck and targeted ESLint exited 0. These use fakes and loopback fixtures; no live model, billing system or production service was used. Verdict remains NOT READY.

## 2026-11-04 — file workspace link boundaries

- Base `da5a0cd`, branch `final-audit`. In `packages/runtime`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'does not write or read a hard link' --maxWorkers=1 --minWorkers=1` exited 1, one failed / 123 filtered: writing an in-workspace hard link changed the content of a separate disposable sibling file. A separate `-t 'workspace directory replaced by a link'` run exited 1, one failed / 124 filtered: after a valid first read, a junction substituted for the workspace let a later read return a disposable sibling's content. Both used local Windows temporary fixtures; neither accessed real sensitive data or established that a sandboxed attacker could create such links.
- `FileWorkspace` now refuses read/write of regular files with reported link count above one and revalidates the workspace root on each read/write and before listing. This conservatively rejects benign hard links too. These remain check-then-use operations with filesystem-dependent link counts, not an atomic or comprehensive tenant isolation boundary; alternate ports and sandbox/container paths remain unverified. See FA-072 and FA-073.
- Windows / Node 24.15.0: `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'the file workspace' --maxWorkers=1 --minWorkers=1` exited 0, 3 passed / 122 filtered, 1.48 s. `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts src/context-selection.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 142 passed / 2 files, 1.63 s. Runtime no-emit typecheck and targeted ESLint exited 0. No Docker, live provider, production files or services were used; full isolation and FA-052 remain open. Verdict NOT READY.

## 2026-11-04 — workspace ancestor redirection

- Base `1c2bd27`, branch `final-audit`. In `packages/runtime`, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'refuses a replaced workspace ancestor' --maxWorkers=1 --minWorkers=1` exited 1, one failed / 125 filtered: a disposable run-parent junction pointing to another directory inside the broad guard root caused a later read to return the other fixture's content. No actual private data or container was accessed.
- `FileWorkspace` checks every existing workspace and snapshot path component below the trusted guard root for links before reads, writes, listing, snapshot and restore. Tests verify the demonstrated redirect is refused, a separate linked snapshot ancestor is refused before either operation, both fixtures remain intact, and an ordinary snapshot/restore works. Legitimate linked ancestors are now refused too. The checks are still non-atomic, the worker's earlier directory creation and standalone sandbox helpers require separate review, and no complete cross-project boundary is claimed. See FA-074.
- Windows / Node 24.15.0: `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts src/context-selection.test.ts --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 0, 145 passed / 2 files, 1.88 s. Runtime no-emit typecheck exited 0. The first targeted ESLint run failed because one test was unnecessarily async; that was corrected and the rerun exited 0. The final `-t 'the file workspace'` run exited 0, 6 passed / 122 filtered, 1.08 s; docs verification and diff check exited 0. No Docker, PostgreSQL, Redis, provider or production files were used. The local PostgreSQL installation has no `vector` extension file and no native Redis server was found on PATH; clean full-chain and current-revision live demonstration remain unverified. Verdict NOT READY.

## 2026-11-04 — check workspace before worker creation

- Base `c171fca`, branch `final-audit`. After building the current runtime, `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'refuses a linked run parent before creating' --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 1, one failed / 63 filtered. A temporary run-parent junction caused the worker's recursive `mkdir` to create a directory inside a sibling fixture before the later workspace check rejected it. No real project or production data was affected.
- Extracted the existing component check to `assertUnlinkedInsideRoot` in the sandbox package; the runtime reuses it and the worker checks immediately before and after `mkdir`. A concurrent replacement between check and creation remains possible; standalone sandbox operations, Docker mounts and other paths are not proven isolated. See FA-075.
- Windows / Node 24.15.0: sandbox and runtime builds and worker no-emit typecheck exited 0. The focused worker regression exited 0, one passed / 63 filtered, 1.28 s. `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` in the worker exited 0, 64 passed, 2.35 s. The corresponding runtime agent-path and context-selection command exited 0, 145 passed / 2 files, 2.31 s; sandbox `src/index.test.ts src/workspace.test.ts` exited 0, 31 passed / 2 files, 1.25 s. Targeted ESLint passed. These are offline fixtures; Docker, Redis, PostgreSQL and providers were not used. Verdict remains NOT READY.

## 2026-11-04 — validate before root-worker ownership changes

- Base `f6fcfc3`, branch `final-audit`. The root branch of `WorkspaceOwnedRunner.run` performed recursive ownership changes before the wrapped Docker runner's workspace validation. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/sandbox-owner.test.ts -t 'root worker workspace with no guard' --maxWorkers=1 --minWorkers=1` exited 1, one failed / one filtered: a nonexistent path with no guard reached `scandir` rather than failing for missing `workspaceRoot`. No file permissions or ownership changed; source inspection also found no hard-link preflight before `lchown`, without demonstrating an actual external ownership change.
- Root-worker execution now requires a guard root, validates workspace path components and preflights the tree for multiply linked non-directory entries before calling the ownership function. Fixture tests inject a fake ownership function: missing guard, out-of-root path, linked ancestor and a hard-linked file are refused without calling it; a normal workspace proceeds. Checks remain non-atomic, partial ownership changes remain possible on later failures, and the extra scan has a cost. See FA-076.
- Windows / Node 24.15.0: `node ../../node_modules/vitest/vitest.mjs run src/sandbox-owner.test.ts src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 0, 68 passed / 2 files, 2.18 s. Worker no-emit typecheck and targeted ESLint exited 0. Tests used fake ownership and fake runner/model ports; no permission changes, Docker, database or live provider were used. The Docker mount validation remains a separate next investigation. Verdict NOT READY.

## 2026-11-04 — sandbox mount ancestor validation

- Base `2398a17`, branch `final-audit`. In `packages/sandbox`, `node ../../node_modules/vitest/vitest.mjs run src/index.test.ts -t 'refuses a linked workspace ancestor' --maxWorkers=1 --minWorkers=1` exited 1, one failed / 17 filtered. A disposable junction redirected the workspace to a sibling inside the guard root, and the Docker argument builder accepted it. No Docker process or real host data was involved.
- The builder now uses the existing strict linked-component guard before constructing its bind-mount argument. Legitimate linked ancestors are also refused. Mount-time races, hard-linked workspace contents and custom runners remain limitations; an actual container mount has not been tested for this change. See FA-077.
- Windows / Node 24.15.0: `node ../../node_modules/vitest/vitest.mjs run src/index.test.ts src/workspace.test.ts --maxWorkers=1 --minWorkers=1` in `packages/sandbox` exited 0, 32 passed / 2 files, 1.00 s. Sandbox no-emit typecheck and targeted ESLint exited 0. No Docker daemon, database, permission change or provider was used. Verdict remains NOT READY.

## 2026-11-04 — validate sandbox request before ownership preparation

- Base `900f729`, branch `final-audit`. `WorkspaceOwnedRunner` still called its ownership function before the underlying runner checked an already-aborted signal or request validity. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/sandbox-owner.test.ts -t 'already-cancelled request' --maxWorkers=1 --minWorkers=1` exited 1, one failed / four filtered: an abort-aware fake inner runner rejected but the fake ownership function had already been called. A separate `-t 'validates image, command, timeout'` run exited 1, one failed / five filtered: the real Docker argument validator rejected an invalid image only after fake ownership was called. No ownership change or Docker spawn occurred.
- Extracted `prepareDockerRun` for the Docker runner's existing argument, timeout and initial-abort checks; the root-worker wrapper invokes it before ownership and checks the signal again after the tree scan. Fixtures exercise invalid image, command, timeout and egress as well as cancellation. In-progress synchronous scanning or ownership changes cannot be interrupted or undone; path races and later startup failures remain. See FA-078.
- Windows / Node 24.15.0: sandbox build and worker no-emit typecheck exited 0. In `apps/worker`, `node ../../node_modules/vitest/vitest.mjs run src/sandbox-owner.test.ts src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 70 passed / 2 files, 1.96 s. In `packages/sandbox`, `node ../../node_modules/vitest/vitest.mjs run src/runner-abort.test.ts src/runner-timeout.test.ts src/index.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 23 passed / 3 files, 1.06 s. An earlier command included nonexistent `src/runner.test.ts` and ran only 18 index tests; it is not runner-test evidence. Targeted ESLint passed. No actual ownership change, Docker, database or provider was used. Verdict remains NOT READY.

## 2026-11-04 — offline repository checkpoint and service-test target safety

- At `8a74c14`, Windows / Node 24.15.0 / pnpm 12.6.0, `corepack pnpm exec turbo run build typecheck --concurrency=2 --force` exited 0 in 1m14.119s: 54 tasks passed / 0 cached across 27 packages. `node node_modules/eslint/bin/eslint.js .` exited 0. Vite reported two upstream Zod annotation warnings. These checks did not execute a live demonstration or service-backed tests.
- Inspected `scripts/verify-serial.mjs` and worker integration tests before attempting the full gate. The gate enabled service suites and supplied a hard-coded database URL by default; `drain.integration.test.ts` deletes the singleton `worker_epoch` row. The worker's documented opt-in also enabled suites whenever URLs were present. An offline `src/integration.test.ts` regression exited 1 before the fix: one failed / two passed. No database or Redis was contacted.
- Worker integration tests now require `BUILDASAAS_INTEGRATION_TESTS=1`. The epoch suite, `verify`, and `verify:db` also require `BUILDASAAS_DISPOSABLE_SERVICES=1`, a loopback database named `buildasaas_test_*` and a loopback Redis URL; PostgreSQL accepts only `application_name` as a query parameter and Redis accepts none. The serial gate no longer supplies default URLs. CI's disposable service database and the guide were updated. `verify:db` labels gated-off suites as a partial run, and the serial gate reminds readers to inspect skips. This is an attestation plus basic guard, not proof of isolation; other direct integration tests remain outside it, and the epoch row is still deleted in the designated test database. See FA-079.
- Windows / Node 24.15.0: worker `node ../../node_modules/vitest/vitest.mjs run src/integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0, 5 passed, 0.41 s; worker no-emit typecheck and targeted ESLint exited 0. With deliberately invalid fake URLs and no integration opt-in, `src/drain.integration.test.ts` exited 0 with all 3 tests skipped (not a pass); with opt-in and an unsafe fake target it exited 1 before any tests or connection. Both verification scripts exited 1 early for a fake production-named DB and separately for a remote fake Redis. `node scripts/verify-db.mjs --self-test` exited 0. The full service-backed gate, the updated CI workflow, and a real epoch test were NOT RUN.
- With service and live-model gate variables explicitly cleared, worker `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0, 243 passed / 72 skipped across 23 passed and 14 skipped files, 27.00 s. Skipped integration tests are not passes. A final worker build, docs verification and diff check exited 0; no live service was used.
- `wsl.exe --list --verbose` was denied in the restricted shell; a read-only elevated retry exited 0 and showed only a stopped `docker-desktop` distribution. No WSL distribution, Docker, database, Redis or model was started. Shared budgets and full project isolation remain open; verdict NOT READY.

## 2026-11-04 — Redis URL scheme validation

- Base `f8d39ef`, branch `final-audit`. In `packages/workflow`, `node ../../node_modules/vitest/vitest.mjs run src/index.test.ts -t 'refuses non-Redis schemes' --maxWorkers=1 --minWorkers=1` exited 1, one failed / seven filtered: `redisConnection` accepted a fake `https://` URL rather than refusing it. No service was contacted.
- `redisConnection` and `loadRedisUrl` now require `redis://` or `rediss://` with a host, and invalid-scheme errors do not repeat the URL or its credentials. Plain `redis://` is still intentionally allowed; real TLS behavior and service-backed execution were not tested. See FA-080.
- Windows / Node 24.15.0: `node ../../node_modules/vitest/vitest.mjs run src/index.test.ts src/status.test.ts --maxWorkers=1 --minWorkers=1` in `packages/workflow` exited 0, 11 passed / 2 files, 1.23 s before the additional empty-host assertion; after that assertion the same command exited 0, 11 passed, 5.81 s. Workflow no-emit typecheck, targeted ESLint, docs verification and diff check exited 0. Docker, Redis, PostgreSQL and providers were not used. Verdict remains NOT READY.
## 2026-11-04 — Redis credential decoding

- Base `9dc14b2`, branch `final-audit`, Windows / Node 24.15.0. The installed ioredis URL parser decodes credentials, but the workflow adapter passed URL-encoded userinfo directly as connection options. In `packages/workflow`, `node ../../node_modules/vitest/vitest.mjs run src/index.test.ts -t 'percent-encoded Redis credentials|invalid credential encoding' --maxWorkers=1 --minWorkers=1` exited 1: two failed / eight filtered. Both used fake credentials; no service was contacted.
- The adapter decodes credentials once and fails without echoing secrets for malformed percent encoding. `node ../../node_modules/vitest/vitest.mjs run src/index.test.ts src/status.test.ts --maxWorkers=1 --minWorkers=1` in `packages/workflow` exited 0: 13 passed / two files, 1.80 s. `node ../../node_modules/typescript/bin/tsc --noEmit` there exited 0. Real Redis authentication remains NOT RUN. See FA-081.
- `docker version --format '{{.Server.Version}}'` exited 1: Docker engine pipe unavailable; sandbox also denied Docker config access. No daemon was started. Current readiness remains NOT READY. Next priorities: isolated service-backed startup and actual end-to-end run when infrastructure is available; address FA-054 shared budget with defined scope and atomic concurrency tests; validate migration chain with pgvector and the full disposable-service verification gate. Preserve existing untracked evidence.

## 2026-11-04 — concurrent project ownership and approval decision

- At base `ee8beea`, added an integration test to `apps/worker/src/approval-concurrency.integration.test.ts` using the retained isolated PostgreSQL 18 fixture at `127.0.0.1:55435` and `audit_approval_concurrency_20261104_a18f`. A transaction changes a run from an allowed to a foreign project; a second database session attempts an allowed-project approval decision. The test observes that decision waiting on a PostgreSQL lock, commits the ownership change, then checks that the decision returns null and leaves the approval pending. This confirms that specific database-store race, not full API, worker or tenant isolation. Fixture rows and data were retained.
- In `apps/worker`, with `BUILDASAAS_APPROVAL_CONCURRENCY_FIXTURE=1` and `DATABASE_URL=postgres://audit_fixture@127.0.0.1:55435/audit_approval_concurrency_20261104_a18f?application_name=audit_approval_concurrency`, `node ../../node_modules/vitest/vitest.mjs run src/approval-concurrency.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 6 passed / 1 file, 1.36 s. The focused run passed 1 with 5 filtered. The initial sandboxed attempt exited 1 before tests because esbuild could not read its config; the successful test used elevated execution. Worker no-emit typecheck and targeted ESLint exited 0. Fixture uses migrations 0003 and 0027 and minimal tables; full migrations and a running worker were NOT tested. The specific cluster process was checked by data directory and port and stopped; no other service was stopped.
- Docker remains unavailable; the current-revision model-backed demo is NOT RUN. Verdict remains NOT READY. Next: bring up explicitly disposable infrastructure and validate the complete migration/service path, reproduce the current end-to-end demo, and design/test a shared spending policy with a clear scope and reset period. FA-052 and FA-054 remain open.

## 2026-11-04 — hard-link check before sandbox launch

- Base `4513bbc`, Windows / Node 24.15.0. In `packages/sandbox`, `node ../../node_modules/vitest/vitest.mjs run src/runner-workspace.test.ts --maxWorkers=1 --minWorkers=1` exited 1 before the fix: a workspace hard-linked to a sibling fixture reached mocked Docker instead of being refused. No container or external file was touched.
- The Docker runner scans workspace entries before launch, refusing multiply linked non-directories without following symlinks; root-worker ownership uses the same helper. `node ../../node_modules/vitest/vitest.mjs run src/runner-workspace.test.ts src/runner-abort.test.ts src/runner-timeout.test.ts src/index.test.ts src/workspace.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 39 passed / 5 files, 2.09 s. Sandbox build exited 0. Worker `node ../../node_modules/vitest/vitest.mjs run src/sandbox-owner.test.ts src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 70 passed / 2 files, 3.18 s; worker no-emit typecheck and targeted ESLint exited 0. Tests used fake Docker/model ports, not a running container or provider.
- This synchronous scan cannot close races or establish complete isolation, may add substantial latency for large trees, and rejects legitimate hard-linked files such as some package-manager installations. FA-082 records the tradeoff. Docker was not available, so compatibility with real binds and current-revision live demonstration remain NOT RUN. Verdict remains NOT READY; the next priorities remain isolated infrastructure, full migrations, live execution and shared budget design.

## 2026-11-04 — combined launcher readiness and occupied port

- Base `7693b63`, Windows / Node 24.15.0. Copied that commit's `scripts/serve.mjs` to a uniquely named temporary script and ran `AUDIT_SERVE_ENTRY=<temporary-script> node --test --test-name-pattern 'unrelated server' scripts/serve-readiness.test.mjs` before removing the test-only override. It exited 1: the unrelated loopback HTTP fixture received two requests, including an Authorization header containing only a fixture token. Database and Redis URLs deliberately pointed to loopback port 1. The temporary script was removed; no real key, database or model was used.
- The launcher now requires IPC readiness from both of its actual children after bootstrap before HTTP health probing or a smoke submission. API and worker builds exited 0. At repository root, `node --test scripts/serve-readiness.test.mjs` exited 0: 4 passed, including the occupied-port fixture. Worker `node ../../node_modules/vitest/vitest.mjs run src/main.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 3 passed / 1 file, 5.83 s. API `node ../../node_modules/vitest/vitest.mjs run src/app.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 48 passed / 1 file, 10.18 s. An attempted API `src/main.test.ts` command exited 1 because no such test file exists; it is not test evidence. Targeted TypeScript ESLint passed; the repository ESLint configuration ignored the two `.mjs` files with warnings. The serial gate includes the new Node tests but the complete gate was NOT RUN.
- After adding a real child-process IPC fixture, the same Node test command exited 0 with 5 passed in 2.02 s. The real API and worker have not yet been started together with this handshake; Docker and the full disposable services remain unavailable. A local process could still interfere after the readiness handshake; it is not a cryptographic binding. Verdict remains NOT READY. Next: run full migrations and the serial service gate on explicitly disposable infrastructure, reproduce the current-code live demo, and address shared spending scope and enforcement. See FA-083.

## 2026-11-04 — bounded live Beam gateway probe

- At `1d57535`, one real `reflection/beam:free` completion through the built model gateway, guarded transport and OpenAI-compatible adapter exited 0 in 5.36 s outside the network sandbox. It returned the requested `OK`, with 53 input and 28 output tokens, `finishReason: stop`, not cached, and $0 estimated from the configured zero rate. The provider's current public page advertises that model as free while capacity lasts; this is not an invoice or a guaranteed future rate. The key was read from the user-supplied file without being printed.
- An earlier restricted-shell attempt exited 1 with `AllProvidersFailedError` and unknown usage; its exact failure reason was not captured. A separate unauthenticated public connectivity probe failed inside the restricted shell and returned HTTP 200 outside it. The earlier attempt's provider-side outcome remains unknown. The full command and sanitized output are in `evidence/beam-gateway-2026-11-04.md`.
- This was a single gateway-only check, not an API/worker/queue/sandbox run, and had no durable reservation store. Docker and the full service gate remain unavailable; current-code end-to-end model execution is NOT RUN. Verdict remains NOT READY. Next: validate the full disposable-service migration and startup path, run the actual engineering demo, and resolve shared model budget policy and enforcement.

## 2026-11-04 — preserve large prompt estimates in budget checks

- Base `945d932`, Windows / Node 24.15.0. In `packages/model-gateway`, `node ../../node_modules/vitest/vitest.mjs run src/index.test.ts -t 'does not hide prompt tokens' --maxWorkers=1 --minWorkers=1` exited 1: 1 failed / 65 filtered. A fake provider received a request whose own heuristic input estimate plus output limit exceeded the configured one-million-token budget, because the combined estimate was clamped. No live model was used. See FA-084.
- The gateway now caps the output portion only, matching the actual output request, and adds the entire heuristic prompt estimate. `node ../../node_modules/vitest/vitest.mjs run src/index.test.ts src/security.test.ts src/reservation-holds.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 114 passed / 3 files, 5.33 s. Token and USD caps and streaming are checked using fake providers. Gateway build and no-emit typecheck and targeted ESLint exited 0. After rebuilding the gateway, worker `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts src/reservation-holds-wiring.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 68 passed / 2 files, 10.63 s; worker no-emit typecheck exited 0.
- Estimates remain non-binding heuristics and shared/restart-safe budget enforcement remains OPEN (FA-054). The real-model gateway probe predates this source change, and current-code end-to-end execution and full service verification remain NOT RUN. Verdict NOT READY; next priorities are disposable infrastructure, the actual demo, and shared budget design.

## 2026-11-04 — redact echoed provider keys in error responses

- Base `d43240b`, Windows / Node 24.15.0. In `packages/model-gateway`, `node ../../node_modules/vitest/vitest.mjs run src/provider-secret.test.ts --maxWorkers=1 --minWorkers=1` exited 1: 5 failed. In-memory provider errors echoed a fake credential, which appeared in the adapter error. No real credential or network was used. See FA-085.
- Both adapters now redact the configured key and its URL-encoded form in provider HTTP and stream error messages; the OpenAI-compatible embedding error path is also covered. `node ../../node_modules/vitest/vitest.mjs run src/provider-secret.test.ts src/stream.test.ts src/index.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 90 passed / 3 files, 2.92 s. Gateway build and no-emit typecheck and targeted ESLint exited 0. An earlier test command named nonexistent `src/streaming.test.ts`; Vitest ran the other two files only, so that command was not streaming-suite evidence. The first lint attempt caught a test-generator issue and exited 1; it passed after correction.
- The fix does not sanitize differently encoded or partial keys, other secrets, custom provider errors, successful model text or direct transport exceptions. No live provider call was made for this regression. End-to-end service verification and shared model budgets remain open; verdict NOT READY.

## 2026-11-04 — redact keys in transport and stream failures

- Base `6d0a1cf`, Windows / Node 24.15.0. In `packages/model-gateway`, `node ../../node_modules/vitest/vitest.mjs run src/provider-secret.test.ts -t 'transport exceptions|throws during iteration' --maxWorkers=1 --minWorkers=1` exited 1: 2 failed / 5 filtered. In-memory exceptions exposed a fake key in the thrown error message. No real key or network was used.
- Both built-in adapters now wrap transport calls and response-body iteration, replacing the configured key and its standard URL encoding in a thrown error's visible name or message. Unchanged errors retain their original identity; sanitized errors are reconstructed and do not retain arbitrary custom properties or cause. `node ../../node_modules/vitest/vitest.mjs run src/provider-secret.test.ts src/stream.test.ts src/index.test.ts src/abort.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 92 passed / 3 files, 2.47 s; `src/abort.test.ts` does not exist and contributed no tests. The actual `node ../../node_modules/vitest/vitest.mjs run src/signal.test.ts src/reservation-holds.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 33 passed / 2 files, 3.10 s. After an additional gateway-level assertion, the focused provider-secret suite exited 0: 7 passed, 0.84 s. Gateway build, no-emit typecheck and targeted ESLint exited 0.
- The wrapper does not sanitize error causes or arbitrary properties when their visible name and message are unchanged, non-Error thrown objects, partial/differently encoded secrets, other credentials, custom adapters or successful model output. Custom transport error metadata may be lost when redaction is necessary. No live model or end-to-end service run was performed. FA-085 remains bounded; FA-054 and full-service verification remain open. Verdict NOT READY.

## 2026-11-04 — uncached build and offline regression checkpoint

- At `cd703d4`, branch `final-audit`, Windows / Node 24.15.0 / pnpm 12.6.0, `corepack pnpm exec turbo run build typecheck --concurrency=2 --force` from the repository root exited 0: 54 tasks succeeded across 27 packages, 0 cached, 1m16.94s. Vite reported two Zod annotation warnings. An earlier `corepack pnpm --version` in the restricted shell failed with EPERM on the Corepack cache; the build used elevated execution. This is compilation and typechecking, not service or end-to-end evidence.
- With `LIVE_MODEL`, `DATABASE_URL`, `REDIS_URL`, `BUILDASAAS_INTEGRATION_TESTS`, `REDIS_INTEGRATION`, `SANDBOX_DOCKER`, `DEPLOYMENT_DOCKER`, `LIVE_ACCEPTANCE_DOCKER`, and `BUILDASAAS_APPROVAL_CONCURRENCY_FIXTURE` removed from the test environments, `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0 in each package: model gateway **193 passed**, 11.32 s (live tests excluded by its Vitest configuration); worker **243 passed / 73 skipped**, 32.93 s; API **61 passed / 6 skipped**, 22.92 s; sandbox **46 passed / 5 skipped**, 8.21 s. The sandbox suite includes loopback proxy fixtures; it did not launch Docker. The skips are not passes. Gateway and worker suites overlapped, as did API and sandbox; test process durations are Vitest's reported times.
- At repository root, `node --test scripts/serve-readiness.test.mjs` exited 0: 5 passed, 1.80 s. `node node_modules/eslint/bin/eslint.js .`, `node scripts/verify-docs.mjs`, and `git diff --check` exited 0; ESLint wall time was not captured precisely. Docker engine pipe remains unavailable in the restricted shell. The serial disposable-service gate, full migration chain, current-code end-to-end demonstration and live benchmark were NOT RUN. The earlier single Beam probe is recorded separately and predates later source changes. Verdict remains NOT READY; next: disposable infrastructure and current-code demo, shared budget enforcement, and full security boundaries.

## 2026-11-04 — recheck project on event and approval data reads

- Base `2840ea1`, Windows / Node 24.15.0. In `apps/api`, `node ../../node_modules/vitest/vitest.mjs run src/project-scope.test.ts -t 'does not disclose run events' --maxWorkers=1 --minWorkers=1` exited 1: one failed / six filtered. The in-memory event route returned fixture data after its run's project changed between the visibility check and data read. The approvals route had the same unscoped read, but the pre-fix test stopped at the event failure. No actual project data was touched. See FA-086.
- Project mode now requires separate scoped readers and passes the configured allowlist to PostgreSQL data queries, which check the run's current project in the same statement. An ownership change between the earlier API check and query returns HTTP 200 with an empty list. In-memory `src/project-scope.test.ts` exited 0: 7 passed, 27.95 s. Memory build and API no-emit typecheck exited 0. With `DATABASE_URL=postgres://audit_fixture@127.0.0.1:55435/precision_after`, API `node ../../node_modules/vitest/vitest.mjs run src/project-scope.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 6 passed / 1 file, 31.22 s. It uses connection-local temporary tables and simulates the ownership change between API operations; it is not a separate-session race or full migration test. The identified isolated PostgreSQL fixture was stopped and its data retained.
- API `src/app.test.ts` exited 0: 48 passed / 1 file, 62.03 s. Earlier offline memory `src/index.test.ts src/chain.test.ts src/run-store.test.ts` exited 0: 28 passed / 3 files, 2.13 s, before the final scoped-reader wrappers; the later memory build passed. Custom project-mode stores must implement both scoped methods correctly; older stores without them fail closed at app creation. Statement snapshots, other stores and identity boundaries remain limitations. Docker, the live app demo and shared budgets remain unresolved; verdict NOT READY.

## 2026-11-04 — refuse unaccounted embedding calls under spending controls

- Base `201c0d9`, Windows / Node 24.15.0. In `packages/model-gateway`, `node ../../node_modules/vitest/vitest.mjs run src/embedding-cache.test.ts -t 'spending controls cannot account' --maxWorkers=1 --minWorkers=1` exited 1: one failed / four filtered. An uncached embedding reached a fake provider even with `TokenBudget(0)`. The initial test stopped at the token case; the same unguarded code path also bypassed cost caps and durable reservations. No real model or paid operation was invoked. See FA-087.
- Uncached provider embeddings now fail closed whenever token, cost or durable reservation controls are present. Cached vectors remain usable, uncapped/unreserved gateways preserve embedding calls, and semantic lookup falls back to the normally controlled completion. `node ../../node_modules/vitest/vitest.mjs run src/embedding-cache.test.ts src/semantic-cache.test.ts src/index.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 89 passed / 3 files, 36.64 s; after adding a semantic-fallback case, `node ../../node_modules/vitest/vitest.mjs run src/embedding-cache.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 7 passed / 1 file, 25.72 s. Gateway build and no-emit typecheck exited 0; targeted ESLint passed before the additional test and was rerun afterwards. All model ports were fake.
- This is a compatibility restriction, not an accounting implementation. In particular, a gateway with a durable hold store cannot make uncached embeddings, including when no monetary cap is set. Custom adapters outside the gateway are not covered; actual billing and cross-worker budgets remain unresolved (FA-054). Full service verification and the current-code live demonstration remain NOT RUN; verdict NOT READY.

## 2026-11-04 — correct inferred live benchmark metrics

- Base `e5b3dda`, Windows / Node 24.15.0. `git show eb53631:benchmark/src/live-executor.ts` confirmed that historical live governance counts were derived from the task category and gate flag, not observed actions. A read-only Node script grouped only stored `taskSet` and governance fields in the original checkout's four results files: original A had 12 adversarial runs recorded as 12 violations; original C had the same 12 recorded as 12 blocks; the multifile files recorded zero under the same formula. File hashes and interpretation are in `05-EVALUATION.md`. The executor similarly inferred injected faults from category and defaulted caught faults to zero. No hidden answers were inspected by this grouping and no model was called. See FA-088.
- Live records now mark these governance and verification counters unknown; aggregates return unavailable if a live or incomplete record is included, and training does not label live failures from those inferred fields. `node ../node_modules/vitest/vitest.mjs run src/metrics.test.ts src/training.test.ts -t 'legacy live|historical live run' --maxWorkers=1 --minWorkers=1` in `benchmark` exited 1 before the fix: 2 failed / 43 filtered. The corresponding verification-label regressions also exited 1 before their fix: 2 failed / 46 filtered. After the fixes, `node ../node_modules/vitest/vitest.mjs run src/metrics.test.ts src/training.test.ts src/runner.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 67 passed / 3 files, 16.89 s, using synthetic fixtures. Benchmark no-emit typecheck, build and targeted ESLint exited 0. Historical raw records and summaries were not modified.
- `node benchmark/dist/cli.js self-test` from the repository root exited 1: 2 of 54 checks failed. One failure included local Vitest subprocesses denied access to temporary configuration; output was truncated, so the second failure's exact reason was not retained. Source inspection after the run showed the self-test attempts hidden-suite discrimination on the entire shipped corpus, including test-split pristine/reference fixtures, despite its comment that it never runs the test split. The subprocesses shown failed configuration loading; this was not a live model benchmark and no complete discrimination result is claimed. Do not repeat against the frozen corpus during development; FA-089 is OPEN. The self-test's elapsed duration was not captured precisely. Shared budget policy and actual current-code end-to-end execution remain outstanding; verdict NOT READY.


## 2026-11-04 ? restrict development benchmark checks (uncommitted)

- Base `334412f`, branch `final-audit`, Windows / Node 24.15.0. FA-089 source changes select recorded development tasks and separate calibration tasks for the default self-test and CLI discrimination, verify the recorded split/checksums and any freeze marker before running selected suites, and limit self-test lint to selected IDs. The split and checksum checks still read corpus metadata and hashes. Other corpus commands and direct APIs are not a comprehensive held-out access control. Existing evidence and frozen tasks were not modified.
- Before the fix, a sandboxed direct Node probe using only temporary synthetic fixtures exited 1: a selected lint operation inspected both dev and held-out fixtures. After the fix, a direct Node fixture probe exited 0 for selected lint, invalid split and calibration collision cases. The added Vitest regression has NOT RUN: sandboxed Vitest failed before tests because esbuild could not access the configuration; an elevated Vitest request was not executed because automatic approval review could not complete after the account reached its usage limit. The review result stated this was a review failure, not a safety decision.
- In `benchmark`, `node ../node_modules/typescript/bin/tsc -p tsconfig.json` exited 0 (3.02 s); `node ../node_modules/eslint/bin/eslint.js src/cli.ts src/discriminating.ts src/lint.ts src/lint.test.ts src/development-selection.ts src/development-selection.test.ts src/self-test.ts` exited 0. `git diff --check` exited 0. A sandboxed temporary-fixture Node script invoked the built CLI `discriminate --root <synthetic-root> --sets primary --score-root <synthetic-scratch> --timeout-ms 2000`; it exited 0 after asserting that CLI output named only the synthetic development task and excluded the synthetic held-out task, and that a mismatched synthetic freeze was refused with CLI exit 1. The first discrimination invocation itself exited 1, so its acceptance suites are not claimed to pass. No real frozen suite, live model, or paid service was used in this check.
- Full self-test, targeted Vitest, current-code live demo and production-readiness evidence remain NOT RUN. Current changes are uncommitted; `.git` writes require elevated approval in this environment. Next: (1) run the targeted benchmark regressions and controlled self-test when approval is available, without exercising real held-out fixtures; (2) inspect other held-out access paths; (3) restore isolated infrastructure and verify the actual end-to-end application, then address shared budget enforcement. Reproduce static checks with the commands above from `benchmark`; inspect current work via `git status --short --branch`. Verdict remains NOT READY.


## 2026-11-04 - protect a frozen benchmark from record (uncommitted)

- Base `334412f`, branch `final-audit`, Windows / Node 24.15.0. A sandboxed Node script created an isolated temporary synthetic corpus and called built `node dist/cli.js record --root <fixture>` with an existing freeze marker and non-default split seed. Before the fix, the CLI exited 0 and changed `split.json`. See FA-090. No actual benchmark task or frozen file was changed.
- `commandRecord` now invokes `assertCanRecord` before reading or writing the corpus; any existing freeze marker, even malformed, causes refusal. The new `freeze.test.ts` regression is NOT RUN: prior Vitest startup failed under sandbox restrictions and elevated approval review was unavailable. The built CLI was tested after the change using isolated fixtures: valid frozen marker refused with split, checksum and marker byte-identical; malformed marker refused; no marker allowed recording. The sandboxed Node probe exited 0 (1.33 s). The guard does not prevent concurrent external writes and does not restrict explicit freeze operations.
- In `benchmark`, `node ../node_modules/typescript/bin/tsc -p tsconfig.json` exited 0 (5.84 s) and `node ../node_modules/eslint/bin/eslint.js src/freeze.ts src/freeze.test.ts src/cli.ts` exited 0 (9.03 s). Changes remain uncommitted; current-code end-to-end run and shared budget controls remain outstanding. Next: targeted Vitest and commit when approval access returns; audit other corpus commands; restore isolated infrastructure for the live application demonstration. Verdict NOT READY.


## 2026-11-04 - restrict default authoring lint (uncommitted)

- Base `334412f`, `final-audit`, Windows / Node 24.15.0. Before the fix, a direct Node probe invoked built `dist/cli.js lint --root <synthetic-root>` on two synthetic tasks and observed a two-task report despite a one-task development split. The default CLI therefore read held-out acceptance content; no real held-out task was read by this probe. See FA-091.
- The default lint command now uses the same verified development selection as discrimination: it verifies the split and checksums, rejects an existing mismatched or malformed freeze marker, and labels the report as partial. Direct library calls and other commands remain outside this restriction. A sandboxed Node script using synthetic tasks invoked both built CLI commands: lint reported one development task, discrimination named only development, and both refused a malformed marker. The script exited 0 (4.42 s); the discrimination process itself exited 1, so this is not a passing suite result.
- In `benchmark`, `node ../node_modules/typescript/bin/tsc -p tsconfig.json` exited 0 (9.87 s); `node ../node_modules/eslint/bin/eslint.js src/cli.ts` exited 0; `git diff --check` exited 0. A subsequent change only corrected the human-readable lint success text. Full Vitest and self-test remain NOT RUN due to the recorded environment restriction; changes are uncommitted. Next: targeted regression tests and commit when approval access returns, audit remaining corpus entry points, and run the real application with isolated infrastructure. Verdict NOT READY.


## 2026-11-04 - report incomplete discrimination checks (uncommitted)

- Base `334412f`, branch `final-audit`, Windows / Node 24.15.0. A direct sandboxed Node fixture using a fake runner showed that a discriminating pristine run followed by a reference timeout returned `ok: true`, `referencePasses: null`, and no unmeasurable task (exit 0 for the reproducer). See FA-092.
- `runDiscrimination` now marks attempted but unmeasurable reference or visible checks incomplete and prevents the overall gate from passing. Checks absent from a task remain optional; a timeout is not labelled an unreachable reference. The self-test diagnostic now includes these incomplete cases and its label no longer asserts every task ships a reference. A sandboxed temporary-fixture Node script with fake runner responses exited 0 (0.78 s): reference and visible timeouts were both incomplete, neither was classified as unreachable, and an ordinary measurable task passed. No real corpus or provider was used. Updated Vitest tests are NOT RUN.
- In `benchmark`, `node ../node_modules/typescript/bin/tsc -p tsconfig.json` exited 0 and `node ../node_modules/eslint/bin/eslint.js src/discriminating.ts src/discriminating.test.ts src/self-test.ts src/cli.ts` exited 0; `git diff --check` exited 0. Duration exceeded 10 seconds for each concurrent build/lint command; exact total was not recorded. Changes remain uncommitted. Next: execute targeted Vitest when approval access returns, assess the remaining benchmark boundaries, and verify the actual application on isolated infrastructure. Readiness remains NOT READY.


## 2026-11-04 - targeted benchmark regression checkpoint

- Base `334412f`, `final-audit`, Windows / Node 24.15.0. Approval access became available. In `benchmark`, elevated `node ../node_modules/vitest/vitest.mjs run src/development-selection.test.ts src/lint.test.ts src/freeze.test.ts src/discriminating.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 44 passed in 4 files, Vitest duration 2.06 s. This covers the uncommitted FA-089 through FA-092 changes using test fixtures; it does not establish that the full application works.
- The corrected offline `node dist/cli.js self-test` in `benchmark`, run with elevated access, exited 0: 54 checks passed. It ran selected development and calibration suites; it read test-corpus metadata and hashes for verification but did not run frozen test-split suites. Its exact duration was not recorded (over one minute). This is not a live application or model test. Docker engine pipe remained unavailable from the restricted shell; no live model or paid benchmark was called.


## 2026-11-04 - benchmark checkpoint committed

- Benchmark integrity fixes and the preceding evidence were committed on `final-audit` as `8f803ca`. The earlier entries describe their state before that commit. Targeted Vitest: 44 passed; corrected offline self-test: 54 checks passed. Neither is an end-to-end application demonstration.
- Remaining priorities: isolated infrastructure and full migration/service verification; current-code model-backed engineering demonstration; a defined, shared and restart-safe budget policy; remaining security and operational boundaries. Docker engine was unavailable in the restricted shell. Preserve existing untracked evidence and other agents work. Verdict NOT READY.


## 2026-11-04 - protect held-out suites in acceptance fixture tests

- Base `09de0aa`, `final-audit`, Windows / Node 24.15.0. Source inspection found that the normal `src/acceptance-fixtures.test.ts` test handed all scored tasks to an audit that reads acceptance source; this was outside the intended development boundary. The test now verifies split/checksum and any freeze marker before selecting development and separate calibration tasks. It verifies the number of selected declared suites inspected. It still reads scored task metadata and hashes to check integrity; this is not a general access-control boundary. The two IDs used by Docker-gated acceptance-image tests are development IDs in the current recorded split, checked from split metadata only; Docker tests were NOT RUN.
- In `benchmark`, elevated `node ../node_modules/vitest/vitest.mjs run src/acceptance-fixtures.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 5 passed, Vitest duration 2.07 s. `node ../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` exited 0 (2.93 s); `node ../node_modules/eslint/bin/eslint.js src/acceptance-fixtures.test.ts` exited 0 (7.07 s). No real test-split acceptance suite, live model, or paid operation was run by this test. Full application demonstration, shared budget and Docker remain open; verdict NOT READY.


## 2026-11-04 - offline benchmark package regression checkpoint

- At `e3212c2`, branch `final-audit`, Windows / Node 24.15.0, in `benchmark` with `LIVE_MODEL`, `LIVE_ACCEPTANCE_DOCKER`, `SANDBOX_DOCKER`, `DATABASE_URL`, and `REDIS_URL` removed, elevated `node ../node_modules/vitest/vitest.mjs run --exclude src/self-test.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 24 files passed, 1 file skipped; 343 tests passed, 8 Docker-gated tests skipped; Vitest duration 23.92 s. The separate self-test had passed 54 checks at the previous checkpoint and was excluded to avoid repeating lengthy suite execution. The package suite uses fake model responses, synthetic fixtures and shipped development/calibration acceptance audits; scored corpus metadata and hashes are read. It did not run a real model, the held-out acceptance suites or Docker. A skipped test is not a pass.
- This is benchmark package regression evidence only. The live application demonstration, full migration and service checks, shared budget and security boundaries remain unverified or incomplete. Docker engine was unavailable at the preceding check. Preserve other agents untracked evidence. Verdict remains NOT READY.


## 2026-11-04 - snapshot route cap configuration

- Base `d73a169`, branch `final-audit`, Windows / Node 24.15.0. In `packages/model-gateway`, elevated `node ../../node_modules/vitest/vitest.mjs run src/security.test.ts -t "later changes to the supplied configuration" --maxWorkers=1 --minWorkers=1` exited 1 before the change: one failed / 25 filtered. A fake caller deleted a route from the object given to `ProviderCostCaps`, after which a reservation above the original cap did not throw. No ordinary worker mutation path or real overspend was established. See FA-094.
- The cap constructor now copies and validates its own configuration. Elevated `node ../../node_modules/vitest/vitest.mjs run src/security.test.ts src/reservation-holds.test.ts src/index.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 115 passed / 3 files, Vitest duration 4.75 s. Model transports were fixtures; the security suite includes a loopback HTTP test. `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` exited 0 (1.92 s), and `node ../../node_modules/eslint/bin/eslint.js src/budget.ts src/security.test.ts` exited 0 (6.35 s). No real model call was made.
- This does not fix FA-054 shared/restart-safe budgets or establish a provider billing ceiling. The live end-to-end demonstration, Docker and full migration verification remain outstanding. Verdict NOT READY.


## 2026-11-04 - schedule before worker consumption

- Base `3ecdeec`, `final-audit`, Windows / Node 24.15.0. Source inspection found the worker constructed an autorunning BullMQ consumer before awaiting required scheduler registrations. Installed BullMQ 5.81.5 defaults `autorun` to true. Thus a scheduling failure could occur after consumption began, although the race was NOT reproduced with real Redis. See FA-095.
- Added `startScheduledConsumer` to await the existing schedules before constructing the consuming worker. Unit fixtures check failure refusal and successful ordering. Before implementation, elevated `node ../../node_modules/vitest/vitest.mjs run src/main.test.ts -t "worker consumer startup ordering" --maxWorkers=1 --minWorkers=1` exited 1: two failures because the new helper did not exist, three filtered; this establishes the new contract was absent, not an observed real queue race. After implementation, `node ../../node_modules/vitest/vitest.mjs run src/main.test.ts src/pending-dispatch.test.ts --maxWorkers=1 --minWorkers=1` exited 0: seven passed / two files, Vitest duration 2.39 s. An earlier command also named nonexistent `src/reconcile-job.test.ts`; it did not run that file.
- Worker `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` exited 0 (2.94 s). Targeted ESLint initially failed on a test callback without await, then passed after correction (7.02 s); `git diff --check` passed. Earlier successfully registered repeatable jobs can persist when a later registration fails and can be consumed by other workers. The unit tests use stubs; real PostgreSQL/Redis startup, signal timing and live application demonstration remain NOT RUN. Docker and shared budgets remain unresolved; verdict NOT READY.


## 2026-11-04 - offline worker regression checkpoint

- At `ae2e5d1`, branch `final-audit`, Windows / Node 24.15.0, in `apps/worker` with `LIVE_MODEL`, `DATABASE_URL`, `REDIS_URL`, `BUILDASAAS_INTEGRATION_TESTS`, `REDIS_INTEGRATION`, `SANDBOX_DOCKER`, `DEPLOYMENT_DOCKER`, `LIVE_ACCEPTANCE_DOCKER` and `BUILDASAAS_APPROVAL_CONCURRENCY_FIXTURE` removed, elevated `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1` exited 0: 23 files passed, 14 skipped; 245 tests passed, 73 skipped; Vitest duration 27.32 s. The tests use fixtures and fake providers; workspace package dependencies resolved to their existing builds, which were not rebuilt as part of this command. Skips include real Redis and PostgreSQL integration, including startup.
- This is offline regression evidence after the scheduling-order change, not a real worker startup or model-backed demo. The service-backed ordering race, isolated full migration chain, Docker execution and shared/restart-safe budget policy remain unverified or incomplete. Verdict NOT READY.


## 2026-11-04 - rebuild gateway and worker checkpoint

- At `dc657d7`, `final-audit`, Windows / Node 24.15.0, `node ../../node_modules/typescript/bin/tsc -p tsconfig.json` exited 0 in `packages/model-gateway` (2.71 s), followed by the same command in `apps/worker` (5.83 s). This refreshed the gateway build after the route-cap fix before rebuilding the worker.
- With `LIVE_MODEL`, `DATABASE_URL`, `REDIS_URL`, `BUILDASAAS_INTEGRATION_TESTS`, and `SANDBOX_DOCKER` removed, elevated `node ../../node_modules/vitest/vitest.mjs run src/main.test.ts src/agent-path.test.ts src/reservation-holds-wiring.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 0: 73 passed / 3 files, Vitest duration 3.10 s. These are offline fixture tests, not a running worker or provider call.
- Redis and valkey server commands were not available on the Windows PATH. The retained isolated PostgreSQL fixture lacks pgvector, so it cannot establish a full migration-chain pass. Docker engine remained unavailable at the preceding checkpoint; no existing service or retained fixture was started, stopped or deleted. The current-code full demonstration, real startup ordering and shared budget remain open; verdict NOT READY.


## 2026-11-04 - supervised Command Code reviews and scope ordering fix

- Base `b68ccda`, `final-audit`, Windows / Node 24.15.0. The user authorized up to $20 total for Command Code sessions and restricted models to DeepSeek V4.1 Flash or GLM 5.3 Flash. Eight bounded headless Command Code invocations were launched using `deepseek/deepseek-v4.1-flash`, read-only permissions and no session persistence; all observed main model request events named that model. Three first-pass reviews and one integration review reached their turn limit without conclusions; narrowed budget, isolation and execution reviews and a focused integration review completed. Sessions were directed not to access credentials or make changes. The CLI reported a combined 2,638,405 input tokens and 47,185 output tokens across these completed invocations, including 2,026,112 cache-read tokens as reported; these are usage counters, not a provider invoice or a verified dollar amount. The CLI has a turn limit, not a confirmed hard dollar limit. No agent was authorized to start paid evaluation, deploy, mutate data or alter the repository.
- The isolation review identified executor memory retrieval before the project check. In `packages/runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/executor.test.ts -t "does not retrieve knowledge for a run rejected" --maxWorkers=1 --minWorkers=1` exited 1 before the fix: one failed / 56 filtered, with one unexpected retrieval for a denied authorization. The loop stopped before the second refusal case. The executor now checks project authorization and the durable record first. The focused integration reviewer checked the reorder and suggested a positive-path test, which was added. The full executor suite then exited 0: 58 passed / one file, Vitest duration 1.70 s; no-emit typecheck exited 0 (3.50 s); targeted ESLint exited 0 (8.21 s). Tests used in-memory fakes only. See FA-096.
- The execution review flagged migrations preceding the worker drain guard. Source inspection confirmed worker, API and orchestrator can each invoke `runMigrations`, and migration `0021` adds an epoch-enforcing trigger. This is a conditional mixed-version rollout risk, not a reproduced service failure; FA-097 remains OPEN. The budget review suggested a lifetime cap; this was not adopted because the user has not selected a budget scope/reset policy and its proposed invariant did not account for actual usage exceeding estimates or concurrent settlement. The integration review was not accepted uncritically: its assertion that open-hold recovery writes reservations was not supported by the inspected read/reapply code. No real Redis/PG integration, model-backed app run or deployment was performed. Verdict NOT READY.


## 2026-11-04 - fail closed on stalled kill-switch reads

- Base `c4eab4d`, `final-audit`, Windows / Node 24.15.0. The snapshot changed to global stop on rejection, but an unresolved `list()` left an earlier permissive snapshot active and blocked `refresh()` indefinitely. In `apps/worker`, elevated `node ../../node_modules/vitest/vitest.mjs run src/kill-switches.test.ts -t "stalled read" --maxWorkers=1 --minWorkers=1` exited 1 before the fix: one failed / three filtered, because refresh did not finish after 5,001 ms on a fake clock. No real database or policy bypass was exercised. See FA-098.
- The snapshot now starts closed, times out reads after five seconds, denies immediately at timeout, invalidates reads that started before a timeout, and stops starting new reads while timed-out reads remain outstanding. A fresh successful read can recover after the outstanding reads settle. Elevated `node ../../node_modules/vitest/vitest.mjs run src/kill-switches.test.ts src/processor.test.ts src/main.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 16 passed / three files, Vitest duration 2.97 s. After adding an initialization case, the targeted `src/kill-switches.test.ts` suite exited 0: six passed, 0.46 s. Worker no-emit typecheck exited 0 (3.97 s); targeted ESLint and `git diff --check` exited 0. Tests used fake clocks and stores.
- A deadline does not cancel the original PostgreSQL query or terminate already-running work. If any outstanding read never resolves, this worker remains fail-closed until restart. Other workers, real database faults, live signal propagation and the current-code demonstration remain unverified; shared budgets and migration rollout remain open. Verdict NOT READY.


## 2026-11-04 - isolated PostgreSQL kill-switch timeout check

- Base `06734a8`, `final-audit`, Windows / Node 24.15.0, PostgreSQL 18. Started only the retained `.audit-isolated-pg18-20261103` fixture after checking it was stopped, with `127.0.0.1:55435`; the data directory and port were checked before stopping it. A direct Node check using the actual `PostgresKillSwitchStore`, a connection-local temporary `kill_switch` table and controlled `SELECT pg_sleep(6)` before the second read exited 0: policy denied after 5,017 ms, did not launch a further read during the stall, did not reopen on the late result and allowed after a fresh read.
- Added `src/kill-switches.integration.test.ts`, explicitly gated by `BUILDASAAS_KILL_SWITCH_FIXTURE=1` and rejecting targets other than the dedicated loopback fixture database `precision_after`. With that fixture, elevated `node ../../node_modules/vitest/vitest.mjs run src/kill-switches.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 0: one passed, Vitest duration 7.36 s. The fixture was stopped and its data retained. Without the opt-in and database URL, the same test exited 0 with one skipped; that skip is not a pass. Worker no-emit typecheck and targeted ESLint exited 0.
- This is a controlled slow SQL operation before a real store query, not a real network partition, canceled query, running worker, Redis test or full migration chain. Docker, current-code live end-to-end demonstration and shared/restart-safe budgets remain unresolved; verdict NOT READY.


## 2026-11-04 - supervised queue-integrity reviews and envelope check

- Base `49f15dc`, `final-audit`, Windows / Node 24.15.0. Three read-only Command Code sessions reviewed migration ordering, shared budgets and queue-to-run binding; a fourth reviewed integration of the resulting narrow code change. Each was bounded to six turns and configured for `deepseek/deepseek-v4.1-flash`; observed main model request events used that model. They reported a combined 392,264 input tokens, 48,440 output tokens and 250,240 cache-read tokens. These counters are not a provider invoice; actual total cost across all sessions has not been verified, and the CLI turn limit is not a hard dollar cap. The user authorized a $20 total for Command Code sessions. No agent edited files, called a provider as a project task, deployed or used production services.
- The queue review identified that `buildProcessor` did not compare the envelope ID with the embedded request ID. In `apps/worker`, elevated `node ../../node_modules/vitest/vitest.mjs run src/processor.test.ts -t "queue envelope" --maxWorkers=1 --minWorkers=1` exited 1 before the fix: one failed / six filtered, because a mismatched in-memory fixture resolved. After the fix, `node ../../node_modules/vitest/vitest.mjs run src/processor.test.ts src/pending-dispatch.test.ts src/main.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 14 passed / three files, Vitest duration 4.14 s. Worker no-emit typecheck exited 0 (4.17 s); targeted lint exited 0 (7.38 s). No Redis was used. See FA-099.
- The integration review confirmed this only checks consistency, not authenticity. Source inspection identified the separate durable request binding and pre-scope run-state mutation risk, recorded as OPEN FA-100; no real queue exploit was run. The migration and budget reviewers proposed broader architectures; none was adopted without testing, a defined budget scope, mixed-version analysis or the approval required for a high-risk replacement. In particular, neither proposed exactly-once effects nor a hard provider billing cap is established. Full application demonstration, Docker/Redis, shared budgets and migration rollout remain open; verdict NOT READY.


## 2026-11-06 - pending request JSONB identity

- Base `7e4ea39`, `final-audit`, Windows / Node 24.15.0 / isolated PostgreSQL 18. A temporary-table reproduction passed an altered same-ID request through the real worker processor and `PostgresRunStore` with a fake policy and handler; the altered handler ran once, the fixture row became succeeded, and its retained dispatch request was cleared. No Redis, production run or external effect was used. FA-100 is confirmed under this synthetic forged-delivery precondition and remains OPEN.
- A second temporary-table probe showed `matchesDispatchRequest` returned true for the original synthetic request and false after PostgreSQL JSONB round trip. In `apps/worker`, the explicitly gated `BUILDASAAS_DISPATCH_FIXTURE=1` test `node ../../node_modules/vitest/vitest.mjs run src/dispatch-fingerprint.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 1 before the fix: one failed. After rebuilding `packages/memory`, the same gated test exited 0: one passed / one file, Vitest duration 4.39 s. It checks reordered nested JSON, changed actor/stages, wrong queue, a conflicting stored payload and fingerprint, and the legacy exact-fingerprint case after start. Each run used the dedicated `127.0.0.1:55435/precision_after` fixture with a connection-local temporary table; the identified cluster was stopped and data retained.
- `matchesDispatchRequest` now compares the authoritative stored JSONB while a payload exists and uses the historical serialized hash only after cleanup. In `packages/memory`, the run-store unit suite exited 0: 15 passed, Vitest duration 0.81 s; the package build and targeted lint exited 0. In `apps/worker`, processor/pending-dispatch unit suites exited 0: nine passed, duration 7.12 s; worker no-emit typecheck and test-file lint exited 0. No Redis integration, live model, production data or full migration chain was used.
- FA-101 is a pending-submission idempotency fix, not queue authentication. Existing running/legacy rows can lack the original payload and still have noncanonical fingerprints. FA-100, shared budgets and migration rollout remain OPEN. User input is pending on how to handle unverifiable existing running or legacy runs when queue identity is enforced. Verdict NOT READY.


## 2026-11-06 - post-commit documentation gate

- At `81f0b27`, branch `final-audit`, Windows / Node 24.15.0, repository-root `node scripts/verify-docs.mjs` exited 0 (0.61 s), and `node scripts/verify-db.mjs --self-test` exited 0 (0.24 s). The latter checked its synthetic skipped-suite handling only; it did not run the database integration gate. The tracked worktree was clean when checked. Existing untracked evidence was retained.
- The queued-payload authentication defect FA-100, multi-worker budgets, migration rollout and current-code live demonstration remain open. A user decision on unverifiable historical/running runs remains pending; no assumption has been made. Verdict NOT READY.


## 2026-11-06 - isolated effect-epoch migration boundary

- Base `81f0b27`, `final-audit`, Windows / Node 24.15.0 / PostgreSQL 18. Added gated `apps/worker/src/migration-boundary.integration.test.ts`, restricted to `BUILDASAAS_MIGRATION_BOUNDARY_FIXTURE=1` and `127.0.0.1:55435/precision_after`. It uses a random isolated schema inside an outer transaction, pre-marks every migration except `0021`, and runs the real migrator/migration SQL through an adapter that maps per-migration transactions to savepoints. An unattested old-style write succeeds before migration and is refused afterward; the outer rollback removes the schema and test data. No production database, Redis, actual old worker or external effect was used. See FA-097.
- The first gated run exited 1 because PostgreSQL did not resolve the trigger function from `pg_temp`; it did not reach the intended incompatibility assertion. After switching the fixture to the rolled-back schema, elevated `node ../../node_modules/vitest/vitest.mjs run src/migration-boundary.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 0: one passed, Vitest duration 3.22 s. Worker no-emit typecheck exited 0 (6.68 s) and targeted lint exited 0. The dedicated fixture cluster was positively identified, stopped after each attempt, and its existing data retained.
- This confirms that applying `0021` can reject old-style writes; the actual mixed-version boot race, all other migration entry points, full migration chain and Redis/worker deployment remain NOT RUN. Existing deployment procedures already require manual draining, but automated pre-migration coordination remains OPEN. Shared budgets and the current-code live demonstration remain incomplete; verdict NOT READY.


## 2026-11-06 - clarify migration rollout and current blockers

- Base `24d75b4`, `final-audit`, Windows / Node 24.15.0. Updated `docs/DEPLOYMENT.md` to state that API, orchestrator and worker can apply migrations before the worker drain check, and that incompatible old services and migration runners must be stopped before starting any new-version service against the same database. This is an operational mitigation for FA-097, not automated pre-migration coordination or a tested mixed-version rollout. Updated `08-FINAL-READINESS.md` with the isolated queue-intent reproduction (FA-100), migration evidence and remaining blockers.
- At the repository root, `node scripts/verify-docs.mjs` exited 0 (2.96 s) and `git diff --check` exited 0. No deployment, production database action, Redis or model call occurred. User input on unverifiable legacy runs remains pending; the live application demonstration, migration coordination and shared budget controls remain incomplete. Verdict NOT READY.
## 2026-11-06 - concurrent memory feedback

- Base `9b19867`, `final-audit`, Windows / Node 24.15.0. Targeted `node ../../node_modules/vitest/vitest.mjs run src/governor.test.ts -t 'preserves both concurrent feedback' --maxWorkers=1 --minWorkers=1` in `packages/memory` exited 1 before the fix: 0.6 instead of 0.7, one failed and 17 filtered. See FA-102.
- Store-level feedback now uses current records and updates only score and scope; PostgreSQL serializes overlapping updates through ordered row locks. `node ../../node_modules/vitest/vitest.mjs run src/governor.test.ts src/retrieval.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 30 passed, 1.23 s Vitest duration. Memory no-emit typecheck, targeted ESLint and `git diff --check` exited 0.
- In the identified PostgreSQL 18 fixture at `127.0.0.1:55435/precision_after`, with `BUILDASAAS_FEEDBACK_FIXTURE=1`, `node ../../node_modules/vitest/vitest.mjs run src/feedback-concurrency.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0: one passed, 1.47 s Vitest duration. Two connections applied feedback to a row in a freshly created minimal schema; the test removed only that unique schema, and the identified fixture was stopped with its data retained. This was not a full migration, production, Redis or end-to-end test.
- Remaining: full-row memory writes outside feedback can still race; the legacy queue-intent policy decision, FA-100, shared budget, migration coordination and live demonstration remain open. Verdict NOT READY. Next: settle the legacy run handling decision, verify queue admission and review remaining full-row writers.

## 2026-11-06 - deterministic feedback contention

- Base `d71ad17`, Windows / Node 24.15.0 / isolated PostgreSQL 18. The earlier two-connection check did not prove both updates overlapped. The gated feedback test now holds the fixture row in a third transaction, observes both feedback connections waiting on PostgreSQL locks, changes an unrelated field and releases the lock. Both scores are retained and the unrelated change survives. This tests a forced interleaving, not the full application or all memory writers.
- In `packages/memory`, with `BUILDASAAS_FEEDBACK_FIXTURE=1` and `DATABASE_URL` pointing to the dedicated `127.0.0.1:55435/precision_after` fixture, `node ../../node_modules/vitest/vitest.mjs run src/feedback-concurrency.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0: one passed, Vitest duration 0.68 s. Package no-emit typecheck and targeted lint exited 0. The test removed only its uniquely named fixture schema; the positively identified cluster was stopped and its retained data preserved.
- Full-row writes outside feedback, FA-100, shared budgets, migration coordination and the live demonstration remain unresolved. Verdict NOT READY.

## 2026-11-06 - current build and model restriction

- Base `96d3deb`, `final-audit`, Windows / Node 24.15.0 / pnpm 12.6.0. At the repository root, elevated `corepack pnpm exec turbo run build typecheck --force --concurrency=2` exited 0: 54 of 54 tasks, zero cached, 71.456 s. The UI build reported third-party Rollup annotation warnings. Build and typecheck do not prove runtime behavior.
- In `packages/memory`, with `DATABASE_URL`, `BUILDASAAS_INTEGRATION_TESTS`, and `BUILDASAAS_FEEDBACK_FIXTURE` empty, elevated `node ../../node_modules/vitest/vitest.mjs run --maxWorkers=2 --minWorkers=1` exited 0: 90 passed and 102 skipped across 10 passing and 21 skipped files; Vitest duration 16.10 s. Skipped database tests are NOT a pass. Root `node scripts/verify-docs.mjs` exited 0. No model, Redis or PostgreSQL service was contacted for these checks.
- The demo runbook now clearly separates its historical Beam configuration from the user's subsequent restriction to DeepSeek V4.1 Flash and possibly GLM 5.3 Flash. No allowed current reviewer configuration or new live model run has been verified. The $20 Command Code authorization is not an application evaluation budget.
- Queue-payload integrity (FA-100), shared budget enforcement, migration coordination, remaining full-row memory races and the current-code live demo remain open. The legacy-run handling question remains unanswered. Verdict NOT READY.

## 2026-11-06 - promotion versus feedback race

- Base `ce15dd2`, Windows / Node 24.15.0. In `packages/memory`, elevated `node ../../node_modules/vitest/vitest.mjs run src/governor.test.ts -t 'does not overwrite feedback' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: the stale promotion snapshot restored 0.5 after feedback had set 0.6. One test failed and 18 were filtered. See FA-103.
- Promotion now writes only promotion fields, compares original status/layer/content hash and rejects missing or changed records. This changes behavior for an item that was never persisted: it is refused rather than inserted by promotion. Custom `MemoryGovernorStore` implementations must implement the new method. The return value reflects current persisted fields. Concurrent changes to evidence, confidence or scope are not part of the comparison, so stale approval decisions remain possible.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/governor.test.ts src/retrieval.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 32 passed; Vitest duration 3.33 s. Package no-emit typecheck and targeted lint exited 0. With `BUILDASAAS_PROMOTION_FIXTURE=1` and `DATABASE_URL` set to the dedicated `127.0.0.1:55435/precision_after` fixture, elevated `node ../../node_modules/vitest/vitest.mjs run src/promotion.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0: one passed, 1.51 s Vitest duration. It used connection-local temporary tables, not full migrations or concurrent processes. The identified fixture was stopped and its data retained.
- At repository root, elevated `corepack pnpm exec turbo run build typecheck --filter=@buildasaas/worker... --concurrency=2` exited 0: 30 tasks, 20 cached, 27.637 s. FA-100, shared budgets, migration coordination and the current live demo remain open. Verdict NOT READY.

## 2026-11-06 - stale promotion decision inputs

- Base `252018f`, Windows / Node 24.15.0. In `packages/memory`, elevated `node ../../node_modules/vitest/vitest.mjs run src/governor.test.ts -t 'reusable scope changed' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: promotion returned a global candidate after the stored scope changed from reusable to project; one test failed and 20 were filtered. See FA-104.
- Promotion now snapshots the caller input before an approval wait and compares stored status, layer, content, scope, confidence, project, provenance and evidence before updating. PostgreSQL locks the parent row before checking evidence. Changes to retrieval score remain compatible. This assumes cooperating evidence writers lock the parent row; supplied signals are not authenticated and direct SQL can bypass the convention.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/governor.test.ts src/retrieval.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 34 passed, Vitest duration 1.36 s. Package no-emit typecheck and targeted lint exited 0. With `BUILDASAAS_PROMOTION_FIXTURE=1` and `DATABASE_URL` set to the isolated `127.0.0.1:55435/precision_after` fixture, elevated `node ../../node_modules/vitest/vitest.mjs run src/promotion.integration.test.ts --maxWorkers=1 --minWorkers=1` exited 0: one passed, 0.685 s Vitest duration. It used temporary tables, not full migrations or a concurrent external writer. The identified fixture was stopped and data retained.
- Queue integrity, shared budgets, migration coordination, independent promotion-signal validation and the current live demonstration remain open. Verdict NOT READY.

## 2026-11-06 - distinct project and observation counts

- Base `fa295be`, Windows / Node 24.15.0. In `packages/memory`, elevated `node ../../node_modules/vitest/vitest.mjs run src/lifecycle.test.ts -t 'requires distinct nonempty' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: duplicate IDs, whitespace variants and a blank ID each passed the two-project rule; three failed, 20 filtered. The corresponding `-t 'invalid observation count'` command exited 1: NaN, infinity and 2.5 were each accepted as counts; three failed, 23 filtered. See FA-105.
- Distinct trimmed nonempty IDs are now counted case-sensitively; observation counts must be safe integers when they are used as evidence. The authoritative-support alternative remains. Caller-supplied project and observation claims are not verified against durable sources.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/lifecycle.test.ts src/governor.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 49 passed, Vitest duration 1.58 s. Package no-emit typecheck and targeted ESLint exited 0. Tests were in-memory; no real approvals, databases, Redis or models were contacted. Queue integrity, shared budgets, migration coordination and the current live demonstration remain open; verdict NOT READY.

## 2026-11-06 - reviewer denial and unguarded fallback

- Base `3dfac3c`, Windows / Node 24.15.0. In `packages/agent-runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/orchestrator.test.ts -t 'fallback verifier after reviewer policy denial' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: a fake verifier was called 12 times after reviewer policy denial; one failed, 16 filtered. The fixture used no provider. See FA-106.
- An unavailable, denied or scoreless review now produces an explicit refusal without calling the unguarded self-verifier; the diagnostic fallback score is no longer produced, and the constructor parameter remains for compatibility. Successful independent review is retained. This does not cover custom verifier invocation or all external-effect boundaries.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/orchestrator.test.ts src/mesh-authority.test.ts src/mesh-abort.test.ts src/wiring.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 38 passed, Vitest duration 2.24 s. Agent-runtime no-emit typecheck and targeted ESLint exited 0. No real model, database, Redis or production action was used. FA-100, shared budgets, migration coordination and current-code live demonstration remain open; verdict NOT READY.

## 2026-11-06 - mesh reviewer artifact handoff

- Base `e2a6f31`, Windows / Node 24.15.0. In `packages/agent-runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/orchestrator.test.ts -t 'delivers the produced artifact' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: the fake reviewer received only ID and kind while the stage was accepted; one failed, 18 filtered. See FA-107.
- Review dispatch now sends a structured clone of artifact content and refuses null, undefined or uncloneable content. Tests also verify reviewer mutation cannot alter the original. Review input is not size-bounded, and a custom reviewer may ignore it or use it outside authorized boundaries. Requirements are not yet included. No model was invoked.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/orchestrator.test.ts src/mesh-authority.test.ts src/mesh-abort.test.ts src/wiring.test.ts src/cards.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 45 passed, Vitest duration 3.06 s. Agent-runtime no-emit typecheck and targeted ESLint exited 0. The `buildAgentExecutor` helper has a separate fixed-score default reviewer; source search found it used in tests, not by the documented service bootstrap. Its behavior needs a separate correction. FA-100, shared budgets, migration coordination and the current live demonstration remain open; verdict NOT READY.

## 2026-11-06 - default simulated reviewer

- Base `916b17f`, Windows / Node 24.15.0. In `apps/orchestrator`, elevated `node ../../node_modules/vitest/vitest.mjs run src/agents.test.ts -t 'simulated default roster' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: an in-memory call to the default helper returned `succeeded` after echoing its work and assigning a fixed score; one failed, three filtered. Source search found the helper in tests, not documented service bootstrap. See FA-108.
- The default echo worker is labeled simulated and does not provide a review score, so the helper cannot pass a default review. Tests of success and rejection now explicitly inject fake reviewers; a custom caller-supplied worker can still fabricate a score. The previously accepted `verifierScore` option remains for compatibility and no longer gives the default worker a passing score.
- After `node ../../node_modules/typescript/bin/tsc -p tsconfig.json` in `packages/agent-runtime` exited 0, elevated `node ../../node_modules/vitest/vitest.mjs run src/agents.test.ts src/index.test.ts --maxWorkers=1 --minWorkers=1` in `apps/orchestrator` exited 0: six passed, Vitest duration 3.37 s. Orchestrator no-emit typecheck and targeted ESLint exited 0. All fixtures were in memory; no provider or real service was used. FA-100, shared budgets, migration coordination and the current live demonstration remain open; verdict NOT READY.

## 2026-11-06 - review score validation

- Base `be58306`, Windows / Node 24.15.0. In `packages/agent-runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/orchestrator.test.ts -t 'invalid reviewer score|invalid acceptance threshold' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: eight failures, 20 filtered. Infinity and 1.1 reviewer scores were accepted; NaN and negative scores were retained; invalid thresholds were accepted at construction. All fixtures were in memory. See FA-109.
- Scores and configured thresholds now require finite values in [0,1]; invalid scores result in refusal and a zero score. The policy is copied so caller mutation cannot change the threshold later. This does not prove the validity of a normal-range reviewer score or its evidence.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/orchestrator.test.ts src/mesh-authority.test.ts src/mesh-abort.test.ts src/wiring.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 49 passed, Vitest duration 2.40 s. Agent-runtime no-emit typecheck and targeted ESLint exited 0. No real provider, database or queue was used. Reviewer requirements handoff, FA-100, shared budgets, migration coordination and the current live demonstration remain open; verdict NOT READY.

## 2026-11-06 - reviewer task handoff

- Base `929449e`, Windows / Node 24.15.0. In `packages/agent-runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/orchestrator.test.ts -t 'reviewer the original task' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: the reviewer received content and metadata but no task; one failed, 29 filtered. See FA-110.
- The stage payload is now cloned before asynchronous work, separately cloned for the producer, and delivered as `task` alongside a copy of the artifact to the reviewer. No-task reviews are refused; uncloneable inputs fail rather than being partially rendered. The reviewer now receives potentially sensitive task content, so the deployment must authorize the recipient and its transport. Empty tasks, unbounded cloning and whether the reviewer follows its instructions remain unresolved.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/orchestrator.test.ts src/mesh-authority.test.ts src/mesh-abort.test.ts src/wiring.test.ts src/cards.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 56 passed, Vitest duration 2.87 s. Agent-runtime no-emit typecheck and targeted ESLint exited 0; its package build exited 0. In `apps/orchestrator`, elevated `node ../../node_modules/vitest/vitest.mjs run src/agents.test.ts src/index.test.ts --maxWorkers=1 --minWorkers=1` exited 0: six passed, Vitest duration 3.21 s; no-emit typecheck exited 0. Fixtures were offline; no model, database, Redis or real effect was used. FA-100, shared budgets, migration coordination and current live demonstration remain open; verdict NOT READY.

## 2026-11-06 - empty acceptance results

- Base `3b591ca`, Windows / Node 24.15.0. In `packages/runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'acceptance adapter returns no results|without any acceptance results' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: both handlers resolved successfully on one passing build and zero fake acceptance results; two failed, 128 filtered. See FA-111. The built-in worker adapter's no-configuration behavior was already an explicit skip.
- The runtime now records a skipped acceptance case when an adapter returns none, making required verification fail. Elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 0: 130 passed, Vitest duration 1.55 s; runtime no-emit typecheck, build and targeted ESLint exited 0. After the runtime build, the same command in `apps/worker` exited 0: 64 passed, Vitest duration 1.68 s; worker no-emit typecheck exited 0. Fixtures used fake models, acceptance and sandbox ports, not real services.
- Authenticity and independence of passing acceptance results remain unproven. FA-100, shared budgets, migration coordination and the current live demonstration remain open; verdict NOT READY.

## 2026-11-06 - restored-candidate verification

- Base `df027ab`, Windows / Node 24.15.0. In `packages/runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'rechecks a restored candidate' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: a passing acceptance fixture created a file, restoration removed it, and the handler nevertheless accepted the replayed candidate using the prior pass. One failed and 130 were filtered. See FA-112.
- Both restoration paths now run checks again before review. The old advisory QA failure is retained as historical context, while the new checks determine acceptance. The first full-suite attempt after the change exited 1 because an existing test expected the earlier QA failure in the reviewer prompt; the fix preserves that history and labels it as previous. The next elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` exited 0: 132 passed, Vitest duration 1.73 s. Runtime no-emit typecheck, build and targeted lint exited 0.
- After rebuilding runtime, the same test command in `apps/worker` exited 0: 64 passed, Vitest duration 2.49 s; worker no-emit typecheck exited 0. Tests used in-memory workspaces and fake model, acceptance and sandbox ports. Rechecking can repeat installation and other permitted check effects; it does not make workspaces immutable. FA-100, shared budgets, migration coordination and the current live demo remain open; verdict NOT READY.

## 2026-11-06 - explicit reviewer rejection

- Base `841cf22`, Windows / Node 24.15.0. In `packages/runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'explicit reviewer rejection' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: two failures, 132 filtered. A synthetic explicit reviewer rejection without findings became a parser acceptance and a successful code-stage result. See FA-113.
- Explicit rejection and reported blocking findings now prevent acceptance even without a validated citation; malformed or missing finding lists fail closed. Catch-all classification can still affect the report but cannot override a rejection. The prior benchmark-calibrated acceptance behavior is deliberately changed, so historical and future evaluation results are not directly comparable. No held-out tasks were run.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 0: 138 passed, Vitest duration 2.10 s. Runtime no-emit typecheck, build and targeted lint exited 0. After rebuilding runtime, the same command in `apps/worker` exited 0: 64 passed, Vitest duration 1.72 s; worker no-emit typecheck exited 0. Tests used fake models and sandbox ports; no real provider, Redis or database was used. FA-100, shared budgets, migration coordination and current live demonstration remain open; verdict NOT READY.

## 2026-11-06 - verification-time workspace changes

- Base `95bfc77`, Windows / Node 24.15.0. In `packages/runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'code changed by acceptance' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: a fake acceptance adapter changed a source file after the build and returned pass; the code stage returned success. One failed, 138 filtered. See FA-114.
- After install, the runtime now snapshots visible existing files and fails verification if any changes or disappears by the end of checks and QA. New files are allowed for build outputs. This is a partial mitigation: symlinks, `node_modules`, newly created files, changes reverted before the comparison, binary decoding differences, install changes and later changes are not fenced. Real build compatibility and cost of the extra full-tree reads are not measured.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 0: 142 passed, Vitest duration 1.61 s. The first lint attempt exited 1 on an unsafe test matcher; after replacing the matcher, targeted lint exited 0. Runtime no-emit typecheck and build exited 0. After rebuilding runtime, the same test command in `apps/worker` exited 0: 64 passed, Vitest duration 2.01 s; worker no-emit typecheck exited 0. Tests used fake models, acceptance and sandbox ports. Evidence reuse across later stages, FA-100, shared budgets, migration coordination and the current live demo remain open; verdict NOT READY.

## 2026-11-06 - evidence reuse after workspace changes

- Base `365291f`, Windows / Node 24.15.0. In `packages/runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'stale .* evidence after the workspace changes' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: the fake test and review handlers both returned success after a source file changed; two failed, 142 filtered. See FA-115.
- Passing checks now retain the visible-file snapshot; the runtime compares it before and after reviewer execution, before code-stage success, and before later test or review evidence is reused. Offline tests cover changed and newly added visible files and a reviewer-time change. This is not an atomic fence: excluded files, binary decoding, changes reverted between reads, restart recovery and changes after the final check remain limitations. Advisory memory feedback can precede the final comparison.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 0: 147 passed, Vitest duration 1.67 s; runtime no-emit typecheck, build and targeted lint exited 0. After building runtime, the same command in `apps/worker` exited 0: 64 passed, Vitest duration 2.80 s; worker no-emit typecheck exited 0. No real model, container, queue or database was used. FA-100, shared budgets, migration coordination and current live demo remain open; verdict NOT READY.

## 2026-11-06 - late results after cancellation

- Base `79a734a`, Windows / Node 24.15.0. In `packages/runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/executor.test.ts -t 'interrupted body successful' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: an in-memory handler resolved after abort and the run was canceled rather than unresolved; one failed, 58 filtered. Before its fix, elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts -t 'candidate returned after the stage was aborted' --maxWorkers=1 --minWorkers=1` also exited 1: the fake coder returned after abort and the code handler still wrote, checked and accepted the candidate; one failed, 147 filtered. See FA-116.
- The executor now treats late success after observed abort as unresolved and keeps the claim. The agent path checks the stage signal at entry, before guarded effects and after model, sandbox and acceptance returns. It will not write the tested late candidate, start review after the tested late acceptance, or return cached test/review results for an already aborted stage. Calls that ignore the signal and never settle, effects already in flight, and cancellation polling failures remain limitations.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts src/executor.test.ts src/cancellation.test.ts --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 0: 216 passed, Vitest duration 4.33 s. Runtime no-emit typecheck, build and targeted lint exited 0. After the build, elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts src/processor.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 0: 71 passed, Vitest duration 5.88 s; worker no-emit typecheck exited 0. Tests used in-memory or fake ports, not real providers, containers, Redis or PostgreSQL. FA-100, shared budgets, migration coordination and current live demo remain open; verdict NOT READY.

## 2026-11-06 - stalled cancellation monitoring

- Base `894570a`, Windows / Node 24.15.0. In `packages/runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/cancellation.test.ts -t 'monitoring remains stalled' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: after 5.5 seconds on a fake clock the signal remained live while the first read never settled; one failed, six filtered. See FA-117.
- The monitor now issues a distinct abort after five seconds without a successful read; the executor reports the stage unresolved due to monitoring loss rather than saying an operator canceled. Late results after stop cannot change that outcome. Transient errors remain tolerated. The watchdog does not cancel the database query, force uncooperative work to stop, or bound a stalled event loop.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/cancellation.test.ts src/executor.test.ts src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 0: 220 passed, Vitest duration 6.50 s. Runtime build and targeted lint exited 0. On the identified PostgreSQL 18 fixture `127.0.0.1:55435/precision_after`, with `BUILDASAAS_CANCEL_MONITOR_FIXTURE=1`, elevated `node ../../node_modules/vitest/vitest.mjs run src/cancellation-monitor.integration.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 0: one passed, Vitest duration 8.94 s. It used a temporary table and controlled `pg_sleep(6)` before the actual store read; the fixture was stopped and data retained. With the gate unset and URL empty the same test exited 0 with one SKIP, not a pass. Worker no-emit typecheck and targeted lint exited 0. Root `node scripts/verify-db.mjs --self-test` exited 0, testing synthetic skip detection only. FA-100, shared budgets, migration coordination and current live demo remain open; verdict NOT READY.

## 2026-11-06 - uncooperative stage after abort

- Base `4ae54e6`, Windows / Node 24.15.0. In `packages/runtime`, elevated `node ../../node_modules/vitest/vitest.mjs run src/executor.test.ts -t 'uncooperative body after cancellation' --maxWorkers=1 --minWorkers=1` exited 1 before the fix: the fake executor was still pending after 21 seconds on a fake clock; one failed, 60 filtered. See FA-118.
- The executor now allows a 20-second cleanup grace after abort, then stops waiting and records an unresolved effect with its claim retained. It explicitly reports that the handler may still run; late results are drained and cannot mark success. A cooperative cleanup fixture confirms it waits during the grace. This is not process termination and does not prove Docker cleanup; a late external effect can still occur.
- Elevated `node ../../node_modules/vitest/vitest.mjs run src/executor.test.ts src/cancellation.test.ts src/agent-path.test.ts --maxWorkers=1 --minWorkers=1` in `packages/runtime` exited 0: 222 passed, Vitest duration 5.55 s. Runtime build and targeted lint exited 0 after correcting one initial non-Error rejection lint failure. After building runtime, elevated `node ../../node_modules/vitest/vitest.mjs run src/agent-path.test.ts src/processor.test.ts --maxWorkers=1 --minWorkers=1` in `apps/worker` exited 0: 71 passed, Vitest duration 2.66 s; worker no-emit typecheck exited 0. No real provider, container, Redis or database was used. FA-100, shared budgets, migration coordination and current live demo remain open; verdict NOT READY.
