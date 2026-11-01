# System risks, critical mistakes and suggestions

**Historical assessment:** implementation and status statements below may predate later changes.
For current dispatch and reconciliation evidence, use `docs/final-audit/03-DEFECT-REGISTER.md`
and `docs/final-audit/02-EXECUTION-TRACE.md`; in particular, the original R8/R55 descriptions are
not the current request-persistence behavior.

What can go wrong in this builder, what it already gets wrong, and what to change — every claim
traceable to a source. Companion to `docs/AGENT-PROFILES.md` (per-role rules),
`docs/SECURITY-REVIEW.md` (security fixes already applied), `docs/ARCHITECTURE-IMPROVEMENTS.md`
(earlier architecture review) and `docs/VERIFYING.md` (verification tiers). This is the
**system-level risk register** those four don't provide.

Read the action table first; everything else is the evidence behind it.

---

## 0. Prioritised actions

`P0` — makes a report untrue, or loses/duplicates data. `P1` — expensive or hard to correct later.
`P2` — quality and efficiency.

| P | Action | Owning module | Smallest testable change | See |
|---|---|---|---|---|
| P0 | **Wire the run path** producer→queue→worker (the blockers below sit in a path nothing calls) | `packages/workflow`, `apps/worker` | a producer-started run completes through `createWorker` | R52 |
| P0 | Make side-effecting stage handlers idempotent | `packages/runtime`, `packages/workflow` | a stage invoked twice with one key produces one external effect | R6, R7, R11 |
| P0 | Add retries **and** a loop/retry ceiling, not only token budgets | `packages/workflow`, `apps/worker` | a failing job is retried; a permanently failing one trips a breaker | R1, R3, R36 |
| P0 | Move injection defense below the prompt layer | `packages/policy`, `packages/agent-runtime` | a privileged action with untrusted provenance is denied by policy | R18–R20 |
| P0 | Make the verification gate actually run, and cover by discovery | `scripts/verify-db.mjs`, `.github/workflows/ci.yml` | a deliberately skipped suite fails the build | R51 |
| P1 | Schedule prompt/model regression against a fixed case set | `packages/evaluation` | a model swap that changes output distribution fails a gate | R12–R14 |
| P1 | Enforce per-agent token/tool caps from the card | `packages/agent-runtime`, `packages/policy` | an agent exceeding `maxTokensPerRun` is stopped, not warned | R2 |
| P1 | Record the six handoff fields on every dispatch | `packages/observability`, `packages/agent-runtime` | a run can be reconstructed from spans alone | R37 |
| P1 | Classify actions by **blast radius** in the policy engine | `packages/policy` | a live-system action requires approval even when allowlisted | R23 |
| P1 | Gate deeper specification on validated problem evidence | `packages/concepts`, `packages/spec` | a concept without a cheapest-validating-experiment entry cannot reach `spec` | R41–R45 |
| P2 | Curate context per role and measure the effect | `packages/memory` | retrieval budget is enforced and quality is compared to a baseline | R33 |
| P2 | Justify the 13-role roster, or merge roles | `packages/agent-runtime/src/cards.ts` | a written justification per role, one sentence each | R48, R49 |
| P2 | Design alerts backwards from failures | `packages/observability` | each alert names the incident it would have caught | R39, R40 |
| P2 | Expand/contract + additive-only migrations for generated products | `packages/implementation` | a generated migration runs beside the previous version | R16 |
| P1 | Survive a dropped database connection, and make lost queued work visible | `packages/memory/src/pool.ts`, `docker-compose.yml` | a worker absent after a failover; a run the producer started that no worker ever saw | R54, R55, R56 |

**Closed so far:** R1 (retries, breaker, and alerts reaching a reader), R6 and R7 (idempotent stage
effects), R18 and R20 (trust is resolved from recorded provenance, so content cannot authorize a
privileged action), R19 for privileged actions (the injection control is architectural, proven with the
prompt guard absent), R21 (every named AI threat class is mapped to a control, a missing control and a
test in `docs/SECURITY-MATRIX.md`), R51 (the gate runs in CI, covers by discovery, and can fail), R52 (the
run path is wired — ADR 0010), R53 (doc claims are checked by a gate that can fail), R54 (a dropped
database connection is survivable), R55 (queued work survives an ungraceful Redis restart, and a lost job
is detectable), R57 (a delivery is
identifiable in the log), R58 (a fail-closed boot explains itself), R59 (the event log read returns the
recent window, and verification covers the whole chain), R60 (the control plane reports the run's verdict,
not the queue's), R61 (a guard's error is a rejection, not an uncaught throw — found by actually running
the sandbox job), and — **for deployments, and only to the extent each entry states** — R25 (a redeploy is
recorded as a redeploy, not as a rollback), R28 (success requires the environment to confirm the release
digest), R29 (the audit correlates the approval with the effect) and R30 (by reusing the existing kill
switch rather than adding a toggle system), R23 (blast radius is an approval threshold the operator sets,
and a stage held for a human is asked in the inbox rather than ended), and R62 (knowledge retrieval is
scoped to a project, and the unscoped read fails closed). Partially closed and marked as such: R22, R26,
R27, R39, R40.
Everything else in this table is open. Each closure lands with its proof pointer on the risk itself.

---

## 1. Method and provenance

Material is cached on disk: `.bookres/digest.md` and `.bookres/findings.json` (9 books, 1,984
passages judged, 1,345 scored relevant; profile fingerprint `5e2260e8e18418a5`). No new model calls
were made for this document.

| Label | Meaning |
|---|---|
| `[book]` | a statement from the corpus, with a **verbatim** quote and its locator |
| `[repo-observed]` | a defect found in this repository, with file and symptom |
| `[inferred]` | my reasoning from those two — explicitly **not** a source claim |

Severity is blast radius × likelihood, using the corpus's own framing (read-only → writes →
external/customer-facing). `blocker` is reserved for things that make a reported result untrue or
lose/duplicate data.

Entry format: **Risk** · **Evidence** · **Applies to** · **Suggestion** · **Signal** ·
**Mitigated?**

### 1.1 Corrections applied

Five claims in the first version of this document were falsified by reading the code. They are
corrected in place, with the evidence that falsified them. A wrong document outranks an improved
system, so this was done before anything else.

| Claim as first written | Evidence that falsified it | Corrected to |
|---|---|---|
| R8 — the write-then-enqueue race, `Mitigated? No` | `BullMqEngine.start` has exactly one caller, `packages/workflow/src/redis.integration.test.ts:49`; the `run.started` append is a *consumer* write at `packages/runtime/src/executor.ts:43`. No producer path exists. | Latent. The race cannot fire because the path is not wired — the real gap is R52. |
| R6/R7 — a retried job repeats its external effects | `attempts` and `backoff` are configured nowhere in the queue or worker; BullMQ's default is `attempts: 1`. | Latent, **and the live defect is the inverse**: a failed job is silently lost. Recorded in R36 and R52. |
| §0 — "Keep `pnpm verify:db` in the release path … already fails closed" | CI provisions Postgres and Redis but runs raw `build/typecheck/lint/test`; `pnpm verify:db` is never invoked. | R51 — the gate exists but does not run, and its coverage is a hard-coded two-package list. |
| R39/R40 — alerts exist but nobody reviews them | `checkAlerts`/`checkCacheAlerts` return `Alert[]` with no caller outside `alerts.test.ts`; no sink exists. | Corrected to "no emitter at all" — there is nothing to review. |
| §0 "See" column — several pointers off by two (e.g. blast radius cited R25, which is the rollback row) | Risk numbering as written in §2–§10. | Index corrected throughout §0. |

Also recorded: `PolicyContext.resource` is required, written to the decision sink, and **never
consulted** by `decide()` (`packages/policy/src/engine.ts:77`) — the policy decision depends on
`action` plus config, and on nothing about the resource.

---

## 2. Cost and budget

### R1 — Runaway spend through retries, not through output length · high · [book]
- **Risk:** cost grows from *repeated attempts* of a failing loop, which a token budget per call does not catch.
- **Evidence:** `Set hard retry limits (3 max). Build circuit breakers that pause the agent and alert a human after repeated failures.` — Playbook p.114
- **Applies to:** `packages/workflow/src/index.ts` (`BullMqEngine`), `apps/worker/src/index.ts`
- **Suggestion:** set explicit BullMQ `attempts`/backoff per job type and add a breaker that pauses the queue after N consecutive failures.
- **Signal:** spend rising while output volume is flat; the same stage failing repeatedly.
- **Mitigated?** **Yes** (2026-10-03). `attempts` and exponential `backoff` are set on every job and
  configurable (`QUEUE_JOB_ATTEMPTS`, `QUEUE_BACKOFF_MS`), proven by
  `packages/workflow/src/redis.integration.test.ts` — a job that fails once is retried and completes
  rather than vanishing. A **circuit breaker** now pauses consumption after three consecutive
  failures and reports the trip once (`packages/workflow/src/breaker.ts`, counters in Redis so they
  survive a restart). Proven by `breaker.integration.test.ts`, which failed with
  `expected false to be true` before the breaker existed.

### R2 — Budgets are per gateway call, not per agent · high · [book]
- **Risk:** one agent can spend the whole run's budget because nothing enforces its own share.
- **Evidence:** `Set hard budgets. Set a maximum number of tool calls and a maximum token budget for each agent. If an agent exceeds its budget, stop it.` — Playbook p.110
- **Applies to:** `packages/agent-runtime/src/cards.ts`, `packages/policy/src/engine.ts`
- **Suggestion:** resolve `AgentContract.maxTokensPerRun` per dispatched task and pass it as the `TokenBudget` for that agent's calls.
- **Signal:** one role's spend dominating a run's ledger.
- **Mitigated?** Partially — the field exists and is unused at the dispatch seam.

### R3 — Long-running loops burn expensive calls through circular reasoning · high · [book]
- **Risk:** an agent re-reading and re-scoring its own output indefinitely.
- **Evidence:** `controlling costs in long-running loops that can waste expensive API calls through circular reasoning` — Playbook p.196
- **Applies to:** `packages/agent-runtime/src/orchestrator.ts` (`progressHalted`), `packages/workflow`
- **Suggestion:** act on `progressHalted` automatically (currently a signal a caller must honour) and cap stage iterations per run.
- **Signal:** identical or oscillating scores across iterations with rising spend.
- **Mitigated?** Partially (2026-10-03): the retry ceiling and breaker from R1 are in place. The
  *loop* half is not — `progressHalted` is still a signal a caller must honour, and nothing caps stage
  iterations per run.
  **Correction (2026-10-19):** the loop that spends is the agent path's, and it is capped per run, four
  ways: revisions (`maxRevisions`, `AGENT_PATH_MAX_REVISIONS`, default 3, after which the run is handed
  to a human, never retried), decomposed steps (`MAX_WORK_STEPS` = 6, extra steps merged into the last),
  context rounds (`maxRounds` = 3), and spend (the per-route cost caps: a call the remaining budget cannot
  afford ends the work as a budget stop, reviewing first a check-passing candidate no reviewer has seen,
  rather than failing at the cap). **Proof:** `packages/runtime/src/agent-path.test.ts` ("records each rejected attempt as
  negative knowledge, then hands off unresolved"; "fails a run the budget stopped with nothing accepted,
  and names the cost cap") and `packages/runtime/src/work-breakdown.test.ts` ("merges the steps past the
  bound into the last one it keeps"). What stays open is the mesh: `progressHalted` has no caller, and
  nothing stops a run whose attempts oscillate before its bound is reached.

### R4 — The 3× ceiling is a rule of thumb worth adopting literally · medium · [book]
- **Evidence:** `First, set token budgets per task. Use a hard limit at about three times your expected usage to catch runaway cases early.` — Playbook p.115
- **Applies to:** `packages/model-gateway/src/budget.ts`, `apps/orchestrator/src/gateway.ts`
- **Suggestion:** derive `TokenBudget` from a measured baseline per stage × 3 rather than a hand-picked number.
- **Signal:** budget refusals clustered on one stage (the estimate is wrong, not the work).
- **Mitigated?** No.

### R5 — Variable model cost is a product risk, not only an infra one · medium · [book]
- **Evidence:** `AI businesses have real variable costs. API calls cost money. Calculate cost per customer before setting price. Keep AI costs under 20-30% of revenue.` — Playbook p.147
- **Applies to:** `packages/concepts` (rubric), `packages/growth`
- **Suggestion:** add cost-per-customer to the concept rubric so ideas whose unit economics cannot hold are rejected before a build.
- **Signal:** concepts passing every axis except cost.
- **Mitigated?** No.

---

## 3. Reliability and consistency

### R6 — A retried job repeats its external effects · **blocker** · [book]
- **Risk:** the same stage sends the email, opens the PR or runs the deploy twice.
- **Evidence:** `restarting a failed task causes the external side effect to happen twice` — DDIA p.499
- **Applies to:** `packages/runtime/src/executor.ts` (stage handlers), `packages/workflow/src/index.ts`
- **Suggestion:** require an idempotency key per (runId, stageKey) and make state-changing handlers dedupe on it.
- **Signal:** duplicated artifacts, PRs or notifications after a worker restart.
- **Latent until:** `attempts` is raised above 1 (`packages/workflow/src/index.ts:91`). Today the queue
  never retries, so this cannot fire — a failed job is instead *lost* (R36, R52).
- **Mitigated?** **Yes** (2026-10-03), and it landed *with* the retries rather than after them. Each
  stage claims its effect before running the body and completes it after (`packages/runtime/src/effects.ts`,
  migration `0011_stage_effect_ledger`); a redelivery loses the claim and is recorded as
  `stage.idempotent_replay` instead of running the body. At-most-once by design: a claim that never
  completed is refused and recorded as `stage.effect_stalled` rather than re-applied. Proven by
  `packages/runtime/src/idempotency.test.ts` — whose first test failed with `expected 2 to be 1`
  before the ledger existed — and by `packages/memory/src/effect-ledger.integration.test.ts`
  (five concurrent claims, exactly one wins).
- **Correction (2026-10-05):** the at-most-once claim above was **not true as written**. The executor
  ran the body, completed the claim, and *then* appended `stage.succeeded` inside the same `try`; when
  that append failed the catch called `release()`, which was an unguarded `DELETE` and removed the
  *applied* record — so the next delivery claimed the effect again and applied it a second time.
  Measured: invocations `1 → 2` and the ledger row gone. `release()` is now guarded with
  `applied_at IS NULL` in both ledger implementations, `complete()` is a compare-and-swap, and the
  completion has its own failure path that never releases; the measured reproduction is the regression
  test in `apps/worker/src/effect-integrity.integration.test.ts` (it was `it.fails` while the defect
  existed). A third path closed on 2026-10-05: a body that throws *after* performing its own effect
  used to be released and retried unconditionally. During final audit, the stage's caller-controlled
  `retrySafe` flag was also found insufficient: a concurrent delivery could repeat an effect after the
  flag released its claim. A failed body now releases a claim only when both the request and its trusted
  local handler opt in; unannotated and mesh handlers retain uncertain claims. This does not establish
  exactly-once effects or prove that a handler's own retry-safe declaration is correct.
- **Correction (2026-11-01):** claims now carry a per-attempt `owner_token` (migration
  `0019_effect_claim_owner`), and `complete`/`release` match it, so a stale attempt cannot complete or
  delete a claim a later attempt recreated. Rows written before the migration stay unowned and stalled.
  This fences ledger mutations **between attempts only** — it is not a lease and does not fence an
  external effect that already ran.
- **Correction (2026-11-01) — rollout:** because that filter is new code, two generations must not
  consume one queue. The worker now refuses to boot while the queue is not drained (a live worker
  connection or an `active` job), enforced across the `0019` boundary and recorded in `worker_epoch`
  (migration `0020_worker_epoch`); see `apps/worker/src/drain.ts` and `docs/DATA-MODEL.md` §2.1. The
  guard refuses to run the two generations together; it does not make them compatible.

### R7 — An ack lost in flight is a duplicate execution · **blocker** · [book]
- **Evidence:** `then retrying the transaction causes it to be performed twice-unless you have an additional application-level deduplication mechanism in place.` — DDIA p.254
- **Applies to:** `RunExecutor` in `packages/runtime/src/executor.ts`
- **Suggestion:** application-level dedupe on the stage key, independent of the queue's own delivery guarantee.
- **Signal:** the event log shows two `stage.succeeded` for the same `(runId, key)`.
- **Latent until:** the same change as R6 — retries enabled without an application-level dedupe.
- **Mitigated?** **Yes** (2026-10-03) by the same claim-based ledger: the claim *is* the application-level
  deduplication mechanism, which is what makes the delivery guarantee irrelevant.
- **Correction (2026-10-05):** the ledger made the *delivery* guarantee irrelevant only once the
  release path stopped deleting applied claims — until then this mitigation was false for the same
  reason R6's was. See R6's correction.
- **Note on `signal`:** its job id still embeds `Date.now()` (`packages/workflow/src/index.ts:147`),
  deliberately. A content hash would silently drop two *intentional* signals of the same name, and a
  duplicate signal is now harmless because the ledger catches the effect it would re-run. Recorded as
  a deviation from the plan, which called for the hash.

### R8 — Write-then-enqueue is a race unless the write is visible · **blocker** · [book]
- **Evidence:** `If the file storage service is linearizable, then this system should work fine. If it is not linearizable, there is the risk of a race condition: the message queue (steps 3 and 4 in Figure 9-5) might be faster than the internal replication inside the storage service.` — DDIA p.354
- **Applies to:** nothing today — the pattern is not wired anywhere. `BullMqEngine.start` has exactly
  one caller, and it is a test (`packages/workflow/src/redis.integration.test.ts:49`).
- **Suggestion:** if a producer-side intent write is ever introduced, carry in the payload everything
  the worker needs and write-then-enqueue in a single path. Do not let the worker depend on a
  projection the producer wrote.
- **Signal:** a worker reading its own run's events and finding them missing.
- **Status:** Latent, and **not the live problem**. No code appends then enqueues; the `run.started`
  append is a consumer write at `packages/runtime/src/executor.ts:43`. What is actually live is R52 —
  the path is not wired at all.
- **Mitigated?** N/A — it cannot fire, and ADR 0010 keeps it that way by rejecting both designs that
  would arm it: a producer-side intent write, and a worker that re-reads a projection.

### R9 — Non-transactional effects cannot be rolled back · high · [book]
- **Evidence:** `say a side effect of processing a message is to send an email, and the email server does not support two-phase commit: it could happen that the email is sent two or more times if message processing fails and is retried` — DDIA p.383
- **Applies to:** notification paths; the `Notifications` pipeline stage
- **Suggestion:** classify every effect as *idempotent* or *de-duplicated*, and refuse to register one that is neither.
- **Signal:** "we sent it twice" reports.
- **Mitigated?** No.

### R10 — Distributed stages lose monolithic atomicity · high · [book]
- **Evidence:** `the atomicity that was trivial in monolithic applications becomes a problem in distributed ones` — FSA ch.25 part 5
- **Applies to:** `packages/pipeline` (Phases 1→8 chain)
- **Suggestion:** define the compensation or the checkpoint for each phase boundary, not only for the whole run.
- **Signal:** a partially-applied phase after a failure that nobody can resume.
- **Mitigated?** Partially — the run gates on failure, but phase boundaries have no compensation story.

### R11 — Retry safety rests on unstated assumptions · high · [book]
- **Evidence:** `An idempotent operation is one that you can perform multiple times, and it has the same effect as if you performed it only once.` — DDIA p.500
- **Applies to:** `packages/runtime`, `apps/worker`
- **Suggestion:** state the three assumptions (deterministic replay, no concurrent writer on the same value, fencing on failover) wherever retry is enabled; fail the review if they are violated.
- **Signal:** a handler declared idempotent that mutates a counter or appends a row.
- **Mitigated?** No.

### R54 — A dropped database connection kills the worker · high · [repo-observed]
- **Risk:** an infrastructure hiccup stops the consumer outright, and the job it was running is left
  with no owner and no terminal event.
- **Evidence (measured 2026-10-05):** with a job mid-flight, `docker compose stop postgres` left the
  worker process gone (`exit 1`), the job in BullMQ's `active` list with no worker holding it, and the
  run with only `run.started` recorded. The mechanism was reproduced directly: `createPool` registers
  no `'error'` listener (`'error' listeners on the pool: 0`), so the idle client's
  `DatabaseError: terminating connection due to administrator command` reaches `uncaughtException` and
  Node terminates the process.
- **Applies to:** `packages/memory/src/pool.ts`, `apps/worker/src/main.ts`
- **Suggestion:** attach a pool `error` handler that records the event instead of throwing, so a
  dropped idle connection is survivable and BullMQ's stalled scan can reconnect the work.
- **Signal:** a worker that is simply absent after a database failover.
- **Mitigated?** **Yes** (2026-10-05): `createPool` attaches an `'error'` listener, so a dropped idle
  connection is recorded rather than thrown; the default writes the reason to stderr and a caller can
  supply its own handler. Pinned by `packages/memory/src/pool.test.ts`, which asserts the listener
  exists and that emitting `'error'` does not throw. **Residual:** the default reports to stderr, not
  to the event log, so a failover is visible to an operator reading logs and not yet in the audit trail.

### R55 — An ungraceful Redis restart loses queued work undetectably · high · [repo-observed]
- **Risk:** work the producer accepted disappears without an error, and nothing can tell that it did.
- **Evidence (measured 2026-10-05):** `redis-cli llen bull:buildasaas-workflow:wait` went `2 → 1` across
  `docker kill` + start, and the lost job's key reported `EXISTS 0`. `appendonly no`, and the shipped
  compose gives Redis no volume. A *governed* restart preserved both jobs (RDB is written on SIGTERM),
  so the exposure is the ungraceful path. Because there is no `run` row, the lost run leaves no trace
  in Postgres either — `startRun` returned successfully.
- **Applies to:** `docker-compose.yml`, `packages/workflow/src/index.ts`, `apps/orchestrator/src/main.ts`
- **Suggestion:** enable AOF and give Redis a volume in the shipped compose; and/or persist the run
  intent before enqueueing, so a lost job is detectable rather than invisible.
- **Signal:** a run the producer believes it started and the worker never saw.
- **Mitigated?** **Yes** (2026-10-05): the shipped `docker-compose.yml` runs Redis with
  `--appendonly yes` and a `redisdata` volume. Re-running the original experiment — two queued jobs,
  `docker kill`, restart — now preserves **both** (`waiting: 2 → 2`, both job keys present) where it
  previously lost one. Loss is also now **detectable** rather than merely rarer: the producer records
  the run's intent in the `run` table *before* enqueueing (migration `0012_run_state`), so a job lost
  in flight leaves a `pending` row. The 2026-10-31 audit found that age-only automatic resolution
  could close live work; the current sweep records a suspected stale run for investigation instead.
  **Residual:** AOF defaults to `appendfsync everysec`, so an ungraceful kill can still lose up to a
  second of writes; the difference is that such a job no longer disappears silently. A second, smaller
  consequence: the gated suites use unique queue names (correctness — a stalled job would otherwise
  outlive a run) and their keys are never reclaimed, so AOF persists them in the volume. That is
  growth to clean up, not a correctness problem.

### R56 — An unresolved effect is reported as failed, and nothing reconciles it · high · [repo-observed]
- **Risk:** the system asserts a failure it cannot know, and the true state is never established.
- **Evidence (measured 2026-10-05):** killing the worker after the effect and restarting produced
  `run.started → stage.effect_stalled → run.finished(failed)` while the effect had happened exactly
  once (marker file) and the claim was left `applied_at IS NULL` permanently. A Postgres outage
  mid-effect produced the same shape. `RunStatus` has no `unknown`, so "the effect never happened" and
  "it happened and the completion was lost" are indistinguishable.
- **Applies to:** `packages/runtime/src/executor.ts`, `packages/runtime/src/types.ts`,
  `packages/memory/src/effect-ledger.ts`
- **Suggestion:** represent the unresolved outcome — the stage status `unresolved` added on 2026-10-05
  is the first half — and add a reconciler over `stage_effect WHERE applied_at IS NULL` that resolves
  or escalates each one.
- **Signal:** a `stage.effect_stalled` row that nobody ever resolves.
- **Mitigated?** **Partially; reopened 2026-10-31.** Three parts:
  1. An unknown effect is not reported as a confirmed failure. An attempt blocked by an existing
     claim returns `unresolved` but leaves the run open because another owner may still be active.
  2. The `run` table records the outcome durably (migration `0012_run_state`), so a run that never
     reached a terminal state is a query rather than an inference.
  3. `reconcileRuns` (`packages/memory/src/reconcile.ts`) identifies old unfinished runs, and the
     scheduled worker records a throttled `run.reconciliation_suspected` event after rechecking the
     run. It no longer closes the run based on age. The earlier live result that marked seeded rows
     `unresolved` demonstrated that old behavior, not safe worker-death detection.
  **Residual:** a genuinely abandoned run remains pending or running until investigated; the system
  has no lease/fencing protocol that proves an active worker cannot continue. An unapplied effect's
  outcome is unknown. Claims written before `0019_effect_claim_owner` have a null owner token and no
  path to completion or release by a new attempt, so they also need operator resolution.
  `BullMqEngine.status()` uses the run record when a resolver is configured and fails closed when it
  is unavailable; resolver-free mode reports delivery state only (see R60).
  **Operator path (2026-11-01):** that investigation now has a supported route —
  `GET /api/recovery/stalled`, `POST /api/runs/:id/resolution` and
  `POST /api/runs/:id/claim-escalation`, backed by `PostgresRunStore.resolveStalled` /
  `escalateStalledClaim`. A verdict needs explicit evidence that the work has stopped, is written with
  its audit event in one transaction, and never re-applies, releases or re-owns a claim. It records the
  operator's attestation; it does not establish that no worker is still active.

---

## 4. Evaluations and testing

### R12 — Prompts are versioned but never regression-tested · high · [book]
- **Evidence:** `The fix is to treat prompts like code. Version them. Test them. Before any model change, run regression tests on a fixed set of inputs.` — Playbook p.115
- **Applies to:** `packages/evaluation` (`PromptRegistry`, `EvalHarness`), `apps/orchestrator/src/workers.ts`
- **Suggestion:** a fixed `EvalCase` set per role, run on every prompt-hash change and on model changes, gating acceptance.
- **Signal:** a prompt edit that changes output with no eval run behind it.
- **Mitigated?** Partially — registry and harness exist; the scheduled gate does not.

### R13 — Providers change models under a stable endpoint · high · [book]
- **Evidence:** `Prompt drift is real. Your prompts can perform differently next month without any change you made. Version-control prompts, run regression tests, and monitor output distributions over time.` — Playbook p.124
- **Applies to:** `packages/model-gateway` (`promptVersion` is in the cache key — correct), `packages/evaluation`
- **Suggestion:** record the resolved model id and version per call in the ledger, and alert when the distribution of scores moves.
- **Signal:** review scores trending down with no code change.
- **Mitigated?** Partially — the cache key protects correctness, not quality.

### R14 — Monitor outputs, not just errors · medium · [book]
- **Evidence:** `Monitor outputs over time, not just for errors but for changes in style, tone, length, and classification patterns. Set alerts when outputs move too far from your baseline.` — Playbook p.115
- **Applies to:** `packages/observability/src/alerts.ts`, `evaluation`
- **Suggestion:** add an output-shape alert (length/score distribution) beside the error and latency rules.
- **Signal:** flat error rate with drifting output.
- **Mitigated?** No.

### R15 — An eval suite that only tests happy paths proves nothing · medium · [book]
- **Evidence:** `The goal is not to prove the system works. It is to find where it breaks.` — Playbook p.182
- **Applies to:** `packages/evaluation`, `packages/verification`
- **Suggestion:** every `EvalCase` set carries adversarial and failure cases; a suite with zero expected-failure cases fails the review gate.
- **Signal:** eval pass rate at 100%.
- **Mitigated?** Partially — red-team probes exist; they are not wired into the eval gate.

### R16 — Defects found late must become cheap tests · medium · [book]
- **Evidence:** `To find performance problems early, we should log performance results and evaluate each performance run against previous results.` — DevOps ch.21 part 7
- **Applies to:** `packages/verification`, and this repo's own suites
- **Suggestion:** log performance/regression results run-over-run so a regression fails early rather than at review.
- **Signal:** the same class of defect found twice.
- **Mitigated?** No.

### R17 — Per-step accuracy compounds · high · [book]
- **Evidence:** `At 85% per-step accuracy, a 10-step workflow succeeds only 20% of the time end-to-end. This compounding failure math is why narrow, focused agents dramatically outperform ambitious multi-step systems.` — Playbook p.88
- **Applies to:** `packages/pipeline`, `apps/orchestrator/src/stages.ts`
- **Suggestion:** publish the end-to-end success expectation for the longest chain and cap chain length until per-step reliability is measured.
- **Signal:** run success rate falling sharply as stage count rises.
- **Mitigated?** No — stage counts were just expanded (4–5 per kind).

---

## 5. Security and trust

### R18 — Fetched content is an injection vector · **blocker** · [book]
- **Evidence:** `Indirect prompt injection is more dangerous because the attacker never interacts with the agent directly. Instead, they hide instructions inside content the agent processes, such as emails, documents, or web pages.` — Playbook p.180
- **Applies to:** `packages/research` (`WebFetcher`), `packages/policy`
- **Suggestion:** keep every fetched artifact `untrusted` end to end and never let it reach a privileged capability (the Rule of Two in `mesh.ts` is the current enforcement).
- **Signal:** an artifact produced by research appearing with a `trusted` label.
- **Mitigated?** **Yes** (2026-10-06): taint no longer has to be *declared* — it is **resolved**. A
  `trusted` dispatch to the mesh must name a provenance the deployment recorded as trusted
  (`AgentMeshOptions.resolveProvenance`), and the `allowRelabel` override that made the refusal
  bypassable is **gone from the type**. A stage's `trustLabel` is likewise a claim substantiated
  through `RunExecutorDeps.resolveProvenance`, and `PolicyEngine` refuses a `live-system` action whose
  trust is anything other than substantiated — absence included. Proof: the ten injection classes in
  `packages/agent-runtime/src/mesh-injection.test.ts` (direct injection, encoded instructions, fake
  system messages, fake tool calls, fake tool results, fake authorization, malicious README, malicious
  documentation, malicious code comments, instructions buried in valid technical content) each fail to
  cross the privileged boundary while still reaching a non-privileged agent; reverting the resolution
  fails all ten. Still open: no scanner at the fetch boundary, and no component supplies a resolver yet,
  so privileged trust cannot currently be *granted* — the fail-closed direction, recorded as a missing
  control in R21.

### R19 — The prompt layer is not a defense · **blocker** · [book]
- **Evidence:** `Prompt injection is the top AI security risk and cannot be reliably defended against through model-layer filters alone. Guardrails require three layers: model-layer instructions, traffic screening in motion, and hard architectural boundaries at the code level.` — Playbook p.192
- **Applies to:** `AGENT_TO_AGENT_GUARD` in `packages/agent-runtime/src/adversarial.ts`
- **Suggestion:** keep the guard as one layer only; add the architectural layer (R20) and a scanner at the fetch boundary.
- **Signal:** a red-team pass where the guard text is the only control that failed.
- **Mitigated?** **Yes, for privileged actions** (2026-10-03). The architectural layer the source asks
  for now exists: `PolicyEngine` refuses a `live-system` action whose input lineage is `untrusted`
  (`packages/policy/src/engine.ts`), and it refuses **before** the breakers so a `humanOnly` breaker
  cannot downgrade the refusal into an approval. The proof is deliberately guard-free —
  `packages/runtime/src/trust.test.ts` denies the stage with `AGENT_TO_AGENT_GUARD` nowhere in the
  path. The prompt guard is now documented as defense-in-depth only (`docs/AGENTIC-MESH.md` §5).
  Still open: no traffic screening at the boundary, and a stage that fails to declare its lineage is
  treated as `trusted`, which the same test asserts so the gap is visible rather than implied.

### R20 — Permissions should come from the source, not the content · high · [book]
- **Evidence:** `The most effective approach today is architectural. Google DeepMind's CaMeL framework uses capability-based access control, where an agent's permissions come from the source of the data and not from what the content says.` — Playbook p.180
- **Applies to:** `packages/policy/src/engine.ts` (authorizes on action + resource today)
- **Suggestion:** add provenance to the authorization input and gate privileged actions on it.
- **Signal:** a policy decision that cannot be explained by the input's provenance.
- **Mitigated?** **Yes** (2026-10-06): authority now comes from the source, not the content. The
  authorization input is *resolved* rather than copied — `RunExecutorDeps.resolveProvenance` turns a
  `provenanceId` into a taint and the executor passes the result, so a stage cannot assert its own
  trust. The identical payload is authorized or refused solely by what the deployment recorded
  (`mesh-injection.test.ts` → "decides the identical payload by the deployment record alone"), and an
  `untrusted` record, a record the resolver has never seen, a missing `provenanceId` and a missing
  resolver all resolve to a refusal. Still open: this is a two-value taint resolved from a reference,
  not a capability derived from the source's own authority, and nothing binds `actor` to an
  authenticated identity (a deployment concern this code deliberately does not manufacture).

### R21 — Named AI threat classes need explicit coverage · high · [book]
- **Evidence:** `identify prompt injection, tool-command forgery, data poisoning, jailbreaks, and model exfiltration as first-class threats` — Dummies p.300
- **Applies to:** `packages/verification`, `packages/evaluation` (`EvalCase`), red-team probes
- **Suggestion:** one probe and one eval case per named class; the classes are the checklist, not a vibe.
- **Signal:** a class with no test that could fail.
- **Mitigated?** **Yes** (2026-10-06): `docs/SECURITY-MATRIX.md` maps each named class to its entry
  point, component, existing control, **missing control**, adversarial test and closure criterion, with
  every gap labelled rather than omitted. Ten prompt-injection classes are executable tests
  (`mesh-injection.test.ts`), and the privileged-handoff refusal is proven against substantiated trust
  (`mesh-provenance.test.ts`). The matrix names one class with **no test at all** — cross-project
  knowledge leakage — which is recorded as open in R62 instead of being implied to be covered.

### R22 — Autonomous reach makes an agent a target · high · [book]
- **Evidence:** `An agent that can operate autonomously across subsystems becomes a tempting target. If compromised - whether through data poisoning, adversarial context manipulation, or simple access control failure - such an agent could cause damage far beyond a single system.` — Dummies p.146
- **Applies to:** `packages/agent-runtime/src/cards.ts` (tool scopes), `packages/policy`
- **Suggestion:** keep tool sets disjoint per role (already asserted for backend/frontend) and audit any role whose tools span planes.
- **Signal:** a card whose tools cross two planes (e.g. `devops` holding `deploy` + `read`).
- **Mitigated?** Partially.

### R23 — Blast radius was not a policy input · high · [book]
- **Evidence:** `An agent that sends emails, processes payments, or changes live systems has a large blast radius. Errors can reach customers before anyone notices.` — Playbook p.54
- **Applies to:** `packages/policy/src/engine.ts`, `packages/approvals`
- **Suggestion:** classify each action read-only / write / live-system and require approval above a threshold, independent of the allowlist.
- **Signal:** a live-system action authorized by allowlist alone.
- **Mitigated?** **Partially** (2026-10-03): `PolicyEngine.classify(action)` now derives
  `read-only | write | live-system` from the same sets the decision already used, and the untrusted
  rule is keyed on it — one definition instead of a second list. **Closed** (2026-10-19): blast radius
  is an approval threshold. `POLICY_APPROVAL_THRESHOLD=write|live-system` makes every action at or above
  that class ask a human even when it is allowlisted, and a recorded approval (`PolicyContext.approved`)
  answers it — after every refusal, so it never unlocks one. The run executor raises a held stage in the
  durable inbox and authorizes it again once approved, so a gate that asks is a question an operator can
  answer rather than a run that ends `unresolved`.
  **Proof:** `packages/policy/src/index.test.ts` (the threshold, an approval answering it, an approval
  never unlocking a refusal, the environment), `packages/runtime/src/executor.test.ts` (approved, denied,
  undecided, and a refusal never asked).

### R24 — Containment beats Byzantine tolerance · medium · [book]
- **Evidence:** `in most systems, if an attacker can compromise one node, they can probably compromise all of them, because they are probably running the same software.` — DDIA p.328
- **Applies to:** `packages/policy`, `packages/approvals`
- **Suggestion:** assume one compromised agent credential exposes its siblings; scope credentials narrowly rather than adding protocol-level resilience.
- **Signal:** one shared credential used by several agents.
- **Mitigated?** Partially — different model families per reviewer, but credentials are process-wide.

---

## 6. Deploy and rollback

### R25 — Rollback by redeploy is not rollback · high · [book]
- **Evidence:** `Roll back is performed by sending customer traffic back to the green environment.` — DevOps ch.23 part 8
- **Applies to:** `packages/operations/src/pipeline.ts` (release plan), `apps/orchestrator/src/stages.ts` (`release`)
- **Suggestion:** the release plan must name a traffic-switch rollback, not a rebuild.
- **Signal:** a rollback procedure containing "re-deploy the previous commit".
- **Mitigated?** **Yes, for deployments** (2026-10-06). `DeploymentProvider.capabilities().rollback`
  declares which of `traffic-switch | redeploy-artifact | none` the deployment actually supports. A
  traffic switch performs a real rollback; a redeploy of a known-good artifact is recorded as
  `redeploy-artifact` on the deployment so it is never read as an atomic rollback; and a provider with
  no rollback capability is **refused** rather than faked. `rolled_back` is written only after the
  resulting release and health are verified. Proof: `packages/deployment/src/service.test.ts` — the
  traffic-switch, redeploy-artifact, refusal and failed-verification cases. Still open for the *generated
  product* plans (`ops_release.rollback` remains an unvalidated string).

### R26 — Monitoring must be wired to release, or nobody notices · high · [book]
- **Evidence:** `The cluster immune system expands upon the canary release pattern by linking our production monitoring system with our release process and by automating the roll back of code when the user-facing performance of the production system deviates outside of a predefined expected range` — DevOps ch.23 part 8
- **Applies to:** `packages/operations`, `packages/observability`
- **Suggestion:** a generated product's release includes the health signal that would trigger its automatic revert.
- **Signal:** a canary whose only gate is "the deploy succeeded".
- **Mitigated?** **Partially, to a stated depth** (2026-10-09). A verified deployment emits
  `deployment.verified` carrying the signal to watch and `KPI.deployFailures`, and a failed or unverified
  one raises a critical alert through the existing `AlertSink`. Since Phase 5 there is also a **reader**:
  the bounded remediation loop in `packages/operations/src/remediation.ts`, scheduled as a queue job by
  `apps/worker/src/remediation-job.ts`, consumes `alert.raised` events, diagnoses them rules-first,
  authorizes its own action through policy (deny-by-default, so an absent allowlist means *recommend
  only*), requires a recorded approval before a rollback, acts through `DeploymentService.rollback` or by
  queueing a Phase 3 repair run, and verifies the result — an applied action that cannot be confirmed is
  recorded `unresolved`, never as success. A queued repair is settled on a later pass, from its run's
  status (`settleRepairs`, `remediation.settled`): `remediated` when the run succeeded (its checks passed
  and an independent review accepted it), `failed` when it failed or could not converge. The breaker counts
  the settled verdict in place of the `unresolved`. A settled repair claims nothing about the alert's
  condition in a running system, because nothing deploys the repair. Bounded attempts and a
  consecutive-failure breaker stop a broken remediation from being re-run, a kill switch stops the loop
  outright, and the outcome is recorded as knowledge.
  **Proof:** `packages/operations/src/remediation.test.ts` and `apps/worker/src/remediation-job.test.ts`
  (unit: detection, rules-first diagnosis, the allowlist gate, approval, act/verify, the attempt bound,
  the breaker, the kill switch, knowledge); `apps/worker/src/remediation.integration.test.ts` (gated on
  `DATABASE_URL`) reads a real `alert.raised` row, rolls back through the real `DeploymentService` against
  real Postgres, and asserts the new `rolled_back` record, its `rollback_of`, the `remediation.*` events
  and the knowledge row.
  **Still open:** a channel exists but is the operator's to configure: with `NOTIFY_WEBHOOK_URL` the worker posts every
  recorded `approval.raised` and `alert.raised` (a tripped worker breaker included) to a Slack-compatible
  webhook (`apps/worker/src/notifier.ts`, proof `notifier.test.ts`); nothing proves anyone reads it, and no run has been driven by
  a machine-generated alert outside a test — the loop is proven against seeded state, not a real incident.

### R27 — Automate the manual deploy steps, in order · medium · [book]
- **Evidence:** `Once we have the process documented, our goal is to simplify and automate as many of the manual steps as possible, such as:` — DevOps ch.23 part 3
- **Applies to:** `packages/operations`, `docker-compose.yml`
- **Suggestion:** document the steps, then automate them one at a time, keeping the documented version as the fallback.
- **Signal:** a deploy that only one person can perform.
- **Mitigated?** **Partially** (2026-10-09). The deployment path itself is automated — a release run's
  `deploy` stage authorizes, preflights, deploys, verifies and reconciles without a human step-by-step —
  and there is now both a real provider and a documented manual procedure it replaces:
  `DEPLOYMENT_PROVIDER=docker-compose` brings the release's image up through a Compose stack, reports
  what is running by image and container (`packages/deployment/src/docker-compose-provider.ts`), and
  `docs/DEPLOYMENT.md` §7.2 documents the same steps by hand. Proven by the Docker-gated suite
  `packages/deployment/src/docker-compose.integration.test.ts` (`DEPLOYMENT_DOCKER=1`), which deploys two
  real releases and verifies one.
  **What is still not proven:** the provider targets a **local Docker daemon**, not a managed staging or
  production environment; there is no CI/CD pipeline driving it, and no run has deployed to anything but
  the test's own Compose project. The risk is closed only to that depth.

### R28 — Deployment is not done until production says so · medium · [book]
- **Evidence:** `After all, we should never consider our code deployment or production change to be done until it is operating as designed in the production environment.` — DevOps ch.28 part 2
- **Applies to:** `packages/operations` (StageHandler for `release`)
- **Suggestion:** the release stage's success condition is an observed metric, not a pipeline exit code.
- **Signal:** "green" releases followed by immediate incidents.
- **Mitigated?** **Yes** (2026-10-06). A deployment is not `succeeded` until the **actual environment**
  confirms it: the provider must report the expected release **digest** running, and the health check
  must pass. A provider that returns success while the target runs something else leaves the deployment
  `failed`, and an unanswerable check leaves it `unresolved` rather than successful — the exit code is
  never the verdict. Proof: `service.test.ts` — "does not report success when the target is running a
  different release", "…when the deployment applies but the application is unhealthy".

### R29 — Audit which commands ran, and who authorized them · medium · [book]
- **Evidence:** `Record automatically, for auditing and compliance purposes, which commands were run on which machines when, who authorized it, and what the output was` — DevOps ch.23 part 4
- **Applies to:** `packages/approvals` (decision records exist), `packages/sandbox` (execution)
- **Suggestion:** correlate approval records with the sandbox command output for the same run.
- **Signal:** an approval with no matching execution record.
- **Mitigated?** **Yes, for deployments** (2026-10-06). A deployment's audit events carry who (actor),
  what (service, release id, artifact, digest, source), where (project, environment), which mechanism
  (traffic switch or redeploy), the result, and the verification it relied on — and no credential, since
  nothing secret is in scope of the subsystem. Who authorised it is recorded as the resolved approval
  (`deployment.approved` names the approver), so the approval and the effect are correlated on one
  `deploymentId`. Proof: the audit case in `service.test.ts` asserts the payload's fields and that no
  payload matches a credential-shaped key. Still open for non-deployment execution (`packages/sandbox`).

### R30 — Feature toggles give a kill switch cheaper than a release · low · [book]
- **Evidence:** `Features that create problems or interruptions in production can be quickly and safely disabled by merely changing the feature toggle setting.` — DevOps ch.23 part 9
- **Applies to:** `packages/policy` (`KillSwitchScope`), generated products
- **Suggestion:** generated products ship a per-feature disable path alongside the global kill switch.
- **Signal:** disabling one feature requires a deploy.
- **Mitigated?** **Yes, by reuse** (2026-10-06). No toggle system was built: the existing `kill_switch`
  already answers this for deployment. A switch scoped to `global` or `product` is evaluated first in
  `PolicyEngine.decide`, so a deployment is `rejected` before any provider call — a cheaper kill than
  another release, and it was already wired. Still open for *generated products*, which are asked to
  ship a per-feature disable path (R30's original suggestion).

---

## 7. Memory and context

### R31 — More memory is not better · high · [book]
- **Evidence:** `More memory is not always better. Store only what the agent needs to do the next task well. Define governance rules: what gets stored, who can update it, how long it lasts, and when it expires.` — Playbook p.93
- **Applies to:** `packages/memory` (lifecycle, promotion, staleness, retention — all now implemented)
- **Suggestion:** measure retrieved-context size per run and treat growth as a defect, not as completeness.
- **Signal:** retrieval budget constantly at its cap.
- **Mitigated?** Yes-ish — promotion gates, staleness, retention and minimization exist; the *measurement* does not.

### R32 — Long pipelines drop their earliest instructions · high · [book]
- **Evidence:** `Context limits. In longer workflows, the amount of information grows. Eventually, earlier instructions get dropped.` — Playbook p.109
- **Applies to:** `packages/memory/src/lifecycle.ts` (constraints), `apps/orchestrator` (injected context)
- **Suggestion:** carry project constraints forward explicitly (they are tier 2 and never demoted by age) and assert their presence at each stage.
- **Signal:** a stage violating a constraint that was established earlier in the run.
- **Mitigated?** Partially — constraints *are* pinned in retrieval; nothing asserts they were seen.

### R33 — Curate context; volume buries signal · medium · [book]
- **Evidence:** `A well-curated 2,000-token context outperforms a bloated 20,000-token dump that buries the signal in noise.` — Playbook p.17
- **Applies to:** `packages/memory/src/retrieval.ts` (`maxItems`/`maxChars`)
- **Suggestion:** compare a smaller budget against the current one on a fixed set of tasks before raising it.
- **Signal:** answers quoting irrelevant retrieved items.
- **Mitigated?** Partially — the budget exists; its value is unmeasured.

### R34 — Route by task, not by ambition · medium · [book]
- **Evidence:** `Second, route models by task. Most steps do not need the most advanced model. Use cheaper models for classification, routing, and extraction. Reserve premium models for complex reasoning.` — Playbook p.116
- **Applies to:** `packages/model-gateway` (tier routing), `apps/orchestrator/src/workers.ts` (per-role tiers)
- **Suggestion:** assert that no role above `M` is used for extraction/classification, and revisit tiers when the corpus says otherwise.
- **Signal:** tier `L` spend on routing or formatting work.
- **Mitigated?** Yes — tiers are per role and route through the gateway.

### R35 — When a stage fails, the model is rarely the cause · high · [book]
- **Evidence:** `Most agent failures are not model failures. They are tool selection failures, memory failures, or design failures.` — Playbook p.17
- **Applies to:** the whole mesh; specifically `packages/model-gateway` (the temptation to upgrade)
- **Suggestion:** make "triage tool selection and memory before raising the tier" an explicit step in the review of a failing stage.
- **Signal:** tier upgrades used as the fix for a repeated failure.
- **Mitigated?** No.

### R62 — Retrieval is not scoped to a project, so knowledge leaks across products · high · [repo-observed]
- **Risk:** a statement learned while building one product is retrievable as context for another. This
  is the cross-project leakage class R21 names, and the opposite of the isolation a multi-tenant memory
  layer implies.
- **Evidence (measured 2026-10-06):** `project_id` is written (`packages/memory/src/knowledge-store.ts`
  :182) and even updated on conflict (:193), but **no query filters on it** — the only `WHERE` clauses
  in that file are `id = $1`, `item_id = $1` and `at < $1`. `allItems()` (:269) is
  `SELECT … FROM knowledge_item ORDER BY created_at ASC` with no predicate, and `MemoryGovernor.retrieve`
  (`packages/memory/src/governor.ts` :121) ranks that unfiltered set, so every project's items are
  candidates for every project's context. `projectId` governs *promotion* eligibility
  (`packages/memory/src/lifecycle.ts` :239), never retrieval scope.
- **Applies to:** `packages/memory/src/knowledge-store.ts`, `packages/memory/src/governor.ts`,
  `packages/memory/src/retrieval.ts`
- **Suggestion:** scope retrieval by project — or make the global layer explicit and the only
  cross-project source — and add a gated suite that writes two projects' items and asserts neither
  retrieval sees the other.
- **Signal:** a retrieval result containing an item whose `projectId` is a different product.
- **Mitigated?** **Yes — closed 2026-10-08.** The read is scoped in SQL: `PostgresKnowledgeStore.scopedItems`
  returns `layer IN ('global','external')` plus the caller's own `working`/`project` rows, and with no
  project id it fails closed to the shared layers alone. `MemoryGovernor.retrieve` reads through it,
  `RetrievalRequest.projectId` and the retrieval-cache key carry the project, the flat `memory` reads
  are scoped the same way (migration `0014_knowledge_project_scope`), and both real call sites pass it.
  **Proof pointer:** the gated suite `packages/memory/src/knowledge-scope.integration.test.ts` writes two
  projects' items and a global item and asserts each project sees its own and the shared layer but never
  the other's, that a NULL-project row is invisible to a scoped caller, and that an unscoped read returns
  only `global`/`external`; the cache key difference is asserted in `packages/memory/src/retrieval-cache.test.ts`;
  the reasoning is recorded in `docs/adr/0011-retrieval-project-scope.md`. Residual: the flat `memory`
  read scope is proven at the store, not through a product-facing caller (none exists yet).

---

## 8. Observability

### R36 — Silent failures are the dangerous class · **blocker** · [book]
- **Evidence:** `Silent failures are more dangerous than loud ones. The agent that quietly misroutes tickets for three weeks is harder to catch than the one that crashes. Log everything. Review regularly.` — Playbook p.124
- **Applies to:** `packages/observability`, `packages/memory` (an agent whose retrieval silently degrades is the example in this repo)
- **Suggestion:** a periodic review of retrieval/score distributions, not error-rate alerting alone.
- **Signal:** a metric that never changes while output quality does.
- **Mitigated?** Partially — spans and events are recorded; scheduled review is not.

### R37 — Reconstruct a handoff from six fields · high · [book]
- **Evidence:** `Traceability: At every agent handoff, log these six things: 1) the full input, 2) the full output, 3) how long it took, 4) how many tokens it used, 5) any errors or retries, and 6) a unique trace ID that connects all the steps together.` — Playbook p.110
- **Applies to:** `packages/agent-runtime/src/mesh.ts` (dispatch), `packages/observability`
- **Suggestion:** every dispatch span carries all six; a run can be reconstructed without the database.
- **Signal:** a handoff you cannot explain after the fact.
- **Mitigated?** Partially — ids, states and scores are recorded; tokens and retries are not on every span.

### R38 — Clock and replication bugs look like data loss, not crashes · medium · [book]
- **Evidence:** `the result is more likely to be silent and subtle data loss than a dramatic crash` — DDIA p.313
- **Applies to:** `packages/memory/src/chain.ts` (hash chain), `packages/observability`
- **Suggestion:** a corruption check (chain verification) on a schedule, alerting on any broken link.
- **Signal:** `verifyChain` failing long after the write.
- **Mitigated?** Partially — `verifyChain` exists; it is not scheduled.

### R39 — Design alerts backwards from failures · medium · [book]
- **Evidence:** `we would delete all the alerts we currently have in our monitoring system. Then, after each user-visible outage, we'd ask what indicators would have predicted that outage and then add those to our monitoring system, alerting as needed.` — DevOps ch.27 part 2
- **Applies to:** `packages/observability/src/alerts.ts`
- **Suggestion:** each rule names the incident it would have caught; rules that cannot be named get removed.
- **Signal:** alerts nobody has ever acted on.
- **Correction:** the gap is larger than first written. There is no *emitter* at all — `checkAlerts`
  and `checkCacheAlerts` return `Alert[]` and have no caller outside `alerts.test.ts`. Nothing is
  produced for anyone to ignore.
- **Mitigated?** **Partially** (2026-10-03): the rules have a reader at last. `AlertSink`
  (`packages/observability/src/alerts.ts`) is called once per fired alert at the end of every run
  (`RunExecutor.raiseAlerts`), and `apps/worker`'s `eventLogAlertSink` records each as `alert.raised`.
  What is still missing is the part this risk is really about: nobody has *reviewed* the rules. Delivery
  exists since 2026-10-19 where it is configured — `NOTIFY_WEBHOOK_URL` posts each recorded alert to a
  webhook (`apps/worker/src/notifier.ts`) — and the worker's consecutive-failure breaker now raises its
  trip as an `alert.raised` (`worker.breaker_tripped`) instead of reporting to no one.

### R40 — Telemetry without a reader is not monitoring · medium · [book]
- **Evidence:** `Worse, the way the breach was detected was not an internal monitoring control, but was far more likely someone outside of the organization` — DevOps ch.37 part 7
- **Applies to:** `packages/observability`, `apps/worker` (maintenance summaries)
- **Suggestion:** route policy denials, breaker trips and maintenance reports into a channel someone reads.
- **Signal:** an incident discovered by a customer.
- **Correction:** see R39 — the alert rules have no caller, so this risk is currently total rather
  than partial.
- **Mitigated?** **Partially, to a stated depth** (2026-10-09). Alerts and breaker trips reach a durable
  reader (`alert.raised` events), and since Phase 5 they also reach a **consumer**: the bounded remediation
  loop (`packages/operations/src/remediation.ts`, scheduled by
  `apps/worker/src/remediation-job.ts`) reads the log, decides, acts and records what it did as an
  auditable event and as knowledge. **Proof:** `packages/operations/src/remediation.test.ts`,
  `apps/worker/src/remediation-job.test.ts` and the gated `apps/worker/src/remediation.integration.test.ts`.
  **Still open:** a channel exists but is the operator's to configure: with `NOTIFY_WEBHOOK_URL` the worker posts every
  recorded `approval.raised` and `alert.raised` (a tripped worker breaker included) to a Slack-compatible
  webhook (`apps/worker/src/notifier.ts`, proof `notifier.test.ts`); nothing proves anyone reads it, and no scheduled *review* of the rules themselves —
  the loop triages each alert, which is not the same thing as someone reading the register, and it only
  reads what its own diagnosis rules match (an unmatched alert becomes a recorded recommendation).

### R57 — `run.started` is emitted per delivery, so the log cannot tell deliveries from runs · medium · [repo-observed]
- **Risk:** the audit trail overstates how many runs happened, and no effect can be attributed to a
  particular attempt.
- **Evidence (measured 2026-10-05):** one run produced two `run.started` events after a worker was
  killed and the job redelivered (seq 103 and 104, and again 544 and 548 for another run). Events carry
  no attempt id and no job id, `effect_key` is set equal to the stage key so effect identity is not
  distinct, and `traceId` is returned but never persisted.
- **Applies to:** `packages/runtime/src/executor.ts`, `packages/memory/src/migrations.ts` (`event_log`)
- **Suggestion:** give the delivery an identity (an attempt id) carried on every event, or make
  `run.started` once-per-run behind an idempotency record.
- **Signal:** two `run.started` events for one run id.
- **Mitigated?** **Yes** (2026-10-05): the delivery number is taken from BullMQ's `job.attemptsMade` in
  `createWorker`, passed through `buildProcessor`, and recorded on `run.started` and `run.finished`
  (`RunExecutor.execute` takes an optional `attempt`). Two deliveries of one run are now
  distinguishable in the log — which is what made the earlier measurements legible. Pinned by
  `apps/worker/src/processor.test.ts`.

### R59 — The event log read returned the oldest window, hiding recent activity · medium · [repo-observed]
- **Risk:** a consumer asking for the log sees a stale window with no sign that anything newer exists,
  so recent activity is invisible exactly when it matters — during an incident.
- **Evidence (measured 2026-10-05):** `PostgresEventLog.read()` was `ORDER BY seq ASC LIMIT 1000`. Once
  `event_log` reached **1009 rows**, two gated suites failed at once asserting on runs they had just
  written, and the failures read as lost events. The default window was the *oldest* 1000 rows.
- **Applies to:** `packages/memory/src/event-log.ts`
- **Suggestion:** return the most recent window in ascending order, and read the whole chain in one
  statement when verifying it.
- **Signal:** a query for events returns nothing recent while `seq` keeps climbing.
- **Mitigated?** **Yes** (2026-10-05): `read()` now selects the newest `limit` rows before ordering them
  ascending, with a regression test asserting that `read(1)` leaves few (rather than thousands of)
  newer rows behind. `verify()` also reads the **whole** chain in a single statement rather than
  through a capped window, so verification cannot silently cover only part of the log; the trade-off
  is that the chain is held in memory in full.

---

## 9. Product validation

### R41 — Building the product is the least efficient way to test the idea · high · [book]
- **Evidence:** `the most inefficient way to test a business model or product idea is to build the complete product to see whether the predicted demand actually exists.` — DevOps ch.29 part 1
- **Applies to:** `packages/concepts` (rubric), `packages/pipeline`
- **Suggestion:** a concept cannot advance to `spec` without a cheapest-validating-experiment entry; the rubric penalises "we will know after the build".
- **Signal:** concepts whose only evidence is post-build.
- **Mitigated?** No — and the platform's whole purpose makes this the cheapest mistake to make.

### R42 — Ask "should we build it, and why" before the spec · high · [book]
- **Evidence:** `Before we build a feature, we should rigorously ask ourselves, "Should we build it, and why?" We should then perform the cheapest and fastest experiments possible to validate through user research whether the intended feature will actually achieve the desired outcomes.` — DevOps ch.29 part 1
- **Applies to:** `packages/concepts/src/pipeline.ts` (gate), `packages/spec`
- **Suggestion:** add the hypothesis + cheapest experiment as fields the Phase-2 gate requires.
- **Signal:** a concept with no falsifiable claim.
- **Mitigated?** No.

### R43 — Define the smallest product, not the ultimate one · medium · [book]
- **Evidence:** `your job as product manager is not to define the ultimate product, it's to define the smallest possible product that will meet your goals` — Inspired ch.10 part 1
- **Applies to:** `packages/spec` (minimisation objective already noted in `AGENT-PROFILES.md` product R2)
- **Suggestion:** assert spec scope did not grow after validation without a recorded reason.
- **Signal:** requirement count rising between spec and implementation.
- **Mitigated?** Partially.

### R44 — Ability to pay is a kill criterion · medium · [book]
- **Evidence:** `We're liable to spend a huge amount of time exploring a real and urgent problem, only to hop into the deadpool due to our customer's budgeting issues.` — Mom Test ch.13 part 4
- **Applies to:** `packages/concepts` (rubric axes)
- **Suggestion:** make willingness-to-pay (from demonstrated current spend) a gate, not a score component.
- **Signal:** high-severity problems whose buyers have no budget.
- **Mitigated?** Partially — it is an axis, not a gate.

### R45 — Do not zoom into specification too early · medium · [book]
- **Evidence:** `Before you have solid evidence that you're fixing a meaningful problem for your customer segment, you can really mess yourself up by zooming in too quickly.` — Mom Test ch.13 part 2
- **Applies to:** `packages/spec` (stage `requirements`)
- **Suggestion:** gate deep specification on validated problem evidence from research, not on concept score alone.
- **Signal:** detailed specs for problems with no evidence bundle.
- **Mitigated?** No.

### R46 — Products rarely fail for bad code · medium · [book]
- **Evidence:** `Most products don't fail because of bad code.` — Playbook p.134
- **Applies to:** the whole pipeline's implicit priority ordering
- **Suggestion:** the verification gate should weigh "does this solve a validated problem" alongside "does it work".
- **Signal:** high test coverage on an unvalidated product.
- **Mitigated?** Partially — gates exist per phase; the weighting is implicit.

---

## 10. Coordination (multi-agent)

### R47 — Failures are mostly specification and coordination · high · [book]
- **Evidence:** `A 2025 study analyzing over 1,600 multi-agent execution traces found that most failures were non-technical: about 42% from unclear specifications, 37% from coordination issues, and 21% from verification gaps.` — Playbook p.109
- **Applies to:** `packages/agent-runtime/src/mesh.ts`, `orchestrator.ts`
- **Suggestion:** invest in schemas and handoffs before adding agents or tiers; measure where failures actually come from per run.
- **Signal:** failures attributed to "the model" without evidence.
- **Mitigated?** Partially — typed handoffs exist.

### R48 — More agents means more coordination · high · [book]
- **Evidence:** `When in doubt, reduce agents. More agents add more coordination overhead.` — Playbook p.110
- **Applies to:** `packages/agent-runtime/src/cards.ts` (13 roles)
- **Suggestion:** write the one-sentence justification per role, or merge; revisit at each ADR sweep. Recorded as unresolved in `AGENT-PROFILES.md` C1.
- **Signal:** two roles producing overlapping artifacts.
- **Mitigated?** No — recorded, not resolved.

### R49 — Typed boundaries are the highest-leverage practice · medium · [book]
- **Evidence:** `The most impactful engineering practice in multi-agent development is typed schemas at every boundary between agents.` — Playbook p.110
- **Applies to:** `packages/shared-types` (`AgentContract`), `mesh.ts` (`MeshTask`)
- **Suggestion:** no free-text handoff; every skill declares input/output schemas and the mesh validates against them.
- **Signal:** an artifact whose shape the consumer guesses.
- **Mitigated?** Partially — cards declare schemas as strings; nothing validates payloads against them.

### R50 — Reliability is earned sequentially · high · [book]
- **Evidence:** `Reliability is earned sequentially.` — Playbook p.29
- **Applies to:** the mesh as a whole; shadow mode is the corpus's countermeasure
- **Suggestion:** new roles and model-backed paths start in shadow mode until they demonstrate reliability (already a rule in `AGENT-PROFILES.md` X9; not yet enforced).
- **Signal:** a newly added role trusted immediately with state-changing capability.
- **Mitigated?** No.

---

## 11. Verification and executability

Two risks about whether the system's own claims can be checked at all. Both come from reading the
code in this pass, not from the corpus.

### R51 — The verification gate cannot fail · **blocker** · [repo-observed]
- **Risk:** a suite that does not run is indistinguishable from one that passes, so "verified" becomes
  a claim about intent rather than execution.
- **Evidence (the state when this was found — see the mitigation below for what changed):**
  `pnpm verify:db` failed closed *when it was invoked*, but CI never invoked it. The CI `verify` job
  provisions Postgres and Redis and then ran raw `build → typecheck → lint → test`
  (`.github/workflows/ci.yml`). Its coverage was declared, not proven: a hard-coded two-entry package
  list in `scripts/verify-db.mjs`. The suites also share one database, and one of them asserted global
  state (a row count and `seq = 1`), so it raced its siblings until it was made self-referential — the
  gate's own isolation was not guaranteed either.
- **Applies to:** `.github/workflows/ci.yml`, `scripts/verify-db.mjs`, `docs/VERIFYING.md`
- **Suggestion:** run `verify:db` in CI; discover gated suites rather than listing them; falsify the
  gate itself by showing that a deliberately skipped suite turns the build red.
- **Signal:** a green CI run whose gated suites reported `SKIP`.
- **Mitigated?** **Yes** (2026-10-03), and the closing was itself demonstrated rather than asserted:
  CI now runs `pnpm verify:db`; the suite list comes from **discovery** rather than a hard-coded
  list; a gated file on disk that does not appear in the run is a failure ("present but not
  executed"); a suite whose gate is something other than the services declares it
  (`// verify-db:requires SANDBOX_DOCKER=1`) and is reported as `GATED OFF` with the variable named
  rather than counted as a pass; and `node scripts/verify-db.mjs --self-test` fails the build if the
  gate ever stops rejecting a skip. The falsification is recorded: with a deliberately skipped gated
  suite present, `pnpm verify:db` **exited 1**; removing it, exit 0 with every gated suite RAN across
  4 discovered packages and one declared gate (14 suites at the time; 17 after the execution-integrity
  suites were added).

### R52 — The run path is not wired end to end · **blocker** · [repo-observed]
- **Risk:** the queue, the worker and the executor each work, but nothing joins them, so no production
  code can start a run. Every retry and idempotency guarantee is therefore theoretical.
- **Evidence:** `BullMqEngine.start` has exactly one caller — `packages/workflow/src/redis.integration.test.ts:49`.
  `WorkflowJobData` is `{runId, kind?, name?, payload?}`, while `RunRequest` needs `actor` and `stages`;
  the only mapping is a caller-supplied `resolve` that the one test fills with `stages: []`
  (`apps/worker/src/index.ts:15`, `apps/worker/src/processor.test.ts:20`).
- **Applies to:** `packages/workflow/src/index.ts`, `apps/worker/src/index.ts`, `apps/orchestrator/src/index.ts`
- **Suggestion:** carry the immutable request in the payload so the worker needs nothing the producer
  wrote, then prove the whole path in the service-gated tier.
- **Signal:** a method with no non-test caller that the documentation nonetheless describes as a flow.
- **Mitigated?** **Yes** (2026-10-03). The request travels in the job payload (`WorkflowJobData<TRequest>`,
  ADR 0010), `startRun` is the producer entry point, and `buildProcessor` is the single mapping — it
  fails loudly on a job with no request. Proven by `apps/worker/src/dispatch.integration.test.ts`
  (2 tests, RAN in the gated tier): a run completes through the queue, and a producer that enqueues
  with no worker running leaves **zero** rows for that run, which the worker then executes anyway.

### R53 — Documentation is an unverified assertion · high · [repo-observed]
- **Risk:** a document states a fact about the code, the code changes, nothing notices, and the next
  reader — human or agent — acts on a false statement. This repository gated its code and its services
  and checked its 23 markdown files with nothing at all.
- **Evidence:** ten concrete false claims found by reading, including an `ARCHITECTURE.md` header that
  still said "no runtime code in this repository yet" while 20 packages and 3 apps existed; Temporal
  named as the control plane and as the approval mechanism in three documents when the implementation
  is BullMQ and `packages/approvals`; a README indexing 13 of 14 docs, 7 of 10 ADRs, and asserting 50
  risks against 52; and a risk row citing a package directory that does not exist. Two were introduced
  *by closing a risk in this same session* — R51's sentence still said CI did not invoke the gate after
  CI started invoking it. That is the whole drift class in one line.
- **Applies to:** `README.md`, `docs/**`, `docs/adr/**`
- **Suggestion:** check the claims the code owns, and falsify the checker.
- **Signal:** a sentence in a document that a `grep` or an `ls` would contradict.
- **Mitigated?** **Yes** (2026-10-03). `scripts/verify-docs.mjs` checks relative links, backticked repo
  paths, `pnpm` script names, migration ids and both README indexes; the scope is deliberately limited
  to code-owned facts so the gate cannot become noise (M28), and it is exempt for exactly one named
  proposal document that argues for files it does not have yet. It runs inside `pnpm verify` and in CI,
  its `--self-test` asserts both directions (a broken corpus is rejected, a clean one accepted), and
  the end-to-end falsification is recorded: raising the README's risk count made `pnpm verify:docs`
  exit 1 naming the file and both numbers. First run against the real docs found 26 problems — one a
  real lie the manual pass had missed.

### R58 — Fail-closed, but mute: the boot reported nothing when the database was unreachable · low · [repo-observed]
- **Risk:** a deployment that refuses to start for a good reason gives the operator no reason, so the
  failure is misdiagnosed or worked around.
- **Evidence (measured 2026-10-05):** with Postgres stopped, both entrypoints exited `1` and printed
  `worker: ` and `orchestrator: ` with an empty reason. `pg` reports a failed connection as an
  `AggregateError` whose own `message` is empty — the detail sits in `errors[]` — so a handler printing
  `error.message` printed nothing at all.
- **Applies to:** `apps/orchestrator/src/main.ts`, `apps/worker/src/main.ts`,
  `packages/observability/src/errors.ts`
- **Suggestion:** describe the error rather than reading one field of it, unwrapping
  `AggregateError.errors[]`.
- **Signal:** a fail-closed boot with a blank reason.
- **Mitigated?** **Yes** (2026-10-05): `describeError` unwraps an `AggregateError` (and nested ones) and
  both entrypoints use it, so the operator now gets `connect ECONNREFUSED …`. Pinned by
  `packages/observability/src/errors.test.ts`.

### R60 — The queue's status is not the run's verdict · medium · [repo-observed]
- **Risk:** asking the queue whether a run succeeded gives a different answer from the run record, and
  the queue is the easier thing to reach for.
- **Evidence (measured 2026-10-05):** `BullMqEngine.status()` maps BullMQ job state to `RunStatus`, so
  a job marked `completed` — which is what happens whenever the executor resolves, including when it
  returns a failed run — reports `succeeded`. Before migration `0012_run_state` there was no other
  record to consult, so the wrong answer was the only answer.
- **Applies to:** `packages/workflow/src/index.ts` (`STATE_MAP`, `status`),
  `packages/memory/src/run-store.ts`
- **Suggestion:** read the `run` table for a run's outcome and the queue only for delivery state, or
  have `status()` consult the run store — rejected, because it would make the control plane depend on
  the database, which ADR 0010 deliberately avoided.
- **Signal:** a run that reads `succeeded` by job state and `failed` (or `unresolved`) in its record.
- **Mitigated?** **Yes** (2026-10-05): `BullMqEngine` takes an injected `RunStatusResolver` and
  `status()` prefers it, falling back to queue state only when there is no record for that run. The
  orchestrator wires it to `PostgresRunStore.statusOf`, and `RunStatus` gained `unresolved`. It is
  injected rather than imported, so the control plane still does not depend on the database (ADR 0010).
  Demonstrated against the live system, one run, both engines: the record read
  `unresolved | body failed and retry safety was not established: no handler for stage 'stage-a'`
  while the queue-only answer was `succeeded` — the defect and the fix in the same output. Pinned by
  the R60 test in `packages/workflow/src/redis.integration.test.ts`.

### R61 — A guard's error escaped the promise contract · medium · [repo-observed]
- **Risk:** a caller handling an asynchronous API the ordinary way — `.catch(…)` on the returned
  promise — receives an uncaught exception instead. A refused sandbox request crashes the caller
  rather than being handled, which is the opposite of what a refusal is for.
- **Evidence (measured 2026-10-05):** `DockerSandboxRunner.run` declared `Promise<SandboxRunResult>` but
  was not `async`, and it called `buildDockerRunArgs` — where the workspace guard lives — synchronously,
  outside the promise. A workspace outside the root therefore *threw* instead of rejecting, and the
  suite's own `expect(…).rejects.toThrow(…)` failed. That made the CI `sandbox` job red, and the job
  had never been run, so the failure was invisible: it only executes with `SANDBOX_DOCKER=1`, which
  `pnpm verify` and `pnpm verify:db` both correctly report as `GATED OFF`.
- **Applies to:** `packages/sandbox/src/runner.ts`, `.github/workflows/ci.yml`
- **Suggestion:** make the method `async`, so every synchronous failure becomes a rejection and the
  declared contract holds.
- **Signal:** an uncaught exception from what looks like a rejected promise.
- **Mitigated?** **Yes** (2026-10-05): `run` is `async`, and the sandbox job's steps now pass locally —
  3 files and 21 tests, including the four docker tests that had always been gated off. The lesson is
  the gate's own: a job nothing runs is a gate that cannot fail, which is why running it locally is
  now part of the release check.

---

## 12. Critical mistakes

Short, blunt, and mostly about this repository rather than the books.

1. **`[repo-observed]` Scoring silently punished the knowledge that helped.** `Orchestrator.recordLearning` passed a *mesh artifact* id to `memory.feedback`, so every retrieved item was judged "unused" and decayed on success. The class of mistake — an identifier from one domain crossing a boundary into another — is the point: it produced plausible-looking numbers for the wrong reason. Fixed in `orchestrator.ts`, with a test that fails on the old behaviour.
2. **`[repo-observed]` A skipped test looked like a passing one.** Every service-gated suite skips without env vars; "verified" was one careless sentence away. `pnpm verify:db` fails closed and prints `RAN`/`SKIP` per suite. This is the mistake most likely to make a report *untrue* — **closed 2026-10-03**: CI invokes the gate, coverage follows discovery, a declared non-service gate is reported as `GATED OFF` rather than counted as a pass, and the gate is falsified on every build (R51).
3. **`[repo-observed]` A placeholder that could not work end to end.** A 64-dimension hashing embedder against a `vector(1536)` column: the vector path was untestable, not merely low quality.
4. **`[repo-observed]` Write amplification on the hot path.** `saveItem` deletes and re-inserts all evidence; `maintain()` re-saves every item. Correct, and it will not scale.
5. **`[repo-observed]` Two owners for one job.** Both `RunExecutor` and the `Orchestrator` retrieved memory, duplicating work and logs — the repository's own "one owner per decision" rule, broken by a new feature.
6. **`[book]` Building the whole product to learn whether it should exist.** The platform makes this failure mode cheap to trigger; the corpus calls it the least efficient test there is (R41).
7. **`[book]` A prompt-layer guard treated as a defense** when the source says model-layer filters alone cannot hold (R19). **Corrected 2026-10-03**: the refusal is now in `PolicyEngine`, proven by a test in which `AGENT_TO_AGENT_GUARD` is nowhere in the path, and the guard is documented as defense-in-depth only.
8. **`[book]` Thirteen roles where the corpus's default is "reduce agents"**, with the justification still unwritten (R48).

---

## 13. Contradictions and open tensions

Existing ones are catalogued in `docs/AGENT-PROFILES.md` §5 and referenced, not repeated. New from
this pass:

- **Single broker vs domain brokers.** The corpus recommends domain-grouped brokers to avoid a
  swamped central queue (`If all messages must go through a single broker, there's a risk that the
  broker will become swamped as the volume of messages increases.` — FSA ch.27 part 5), while this
  system deliberately runs one queue through one orchestrator. The invariant is defensible for a
  single run; it should be revisited as run volume grows.
- **Sequential reliability vs a Level-5 starting point.** `Reliability is earned sequentially.`
  (p.29) against a design that begins as a full mesh — unresolved, and the reason R50 exists.
- **Cheap validation vs the builder's purpose.** R41 cuts against what this product *is*. The
  resolution is ordering (validate before building), not abstention; recorded so it is a decision
  rather than an oversight.

---

## 14. What this document does not cover

- **No implementation.** It proposes; executing any item is a separate plan.
- **Thin corpus material for:** frontend/accessibility specifics, Kubernetes/infra topology, and
  multi-region consistency (the corpus's clock-skew and quorum material assumes a cluster this
  system does not yet run).
- **Not verified against running infrastructure.** All `[repo-observed]` items are code-level
  findings; none is a measured production incident, because there is no production.
- **`applies_to` is a lead, not a fact.** Paths were confirmed to exist, but whether a risk bites
  depends on how the module is used — treat every "Applies to" line as a place to look.
