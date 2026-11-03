# Data Model — Autonomous SaaS Builder

Postgres is the system of record. pgvector provides semantic recall. The event log is
append-only and hash-chained. All identifiers are UUIDv7 unless noted. Timestamps are
`timestamptz` (UTC).

## 1. Entity overview

| Group | Entities |
|---|---|
| Execution | `run`, `workflow`, `stage`, `task`, `agent_invocation`, `model_call`, `model_unknown_usage`, `model_reservation_hold` |
| Knowledge | `source`, `raw_doc`, `record`, `problem`, `signal`, `opportunity`, `concept`, `score`, `dissent` |
| Product | `product`, `spec_section`, `persona`, `job`, `journey`, `workflow_def`, `requirement`, `component`, `api_contract`, `data_table` |
| Verification | `test_case`, `test_run`, `defect`, `fix_candidate`, `audit_finding`, `review` |
| Delivery | `repo`, `build`, `artifact`, `deployment`, `release`, `migration` |
| Operations | `metric`, `metric_point`, `slo`, `alert`, `incident`, `experiment`, `experiment_result` |
| Governance | `approval`, `policy_decision`, `budget`, `budget_entry`, `credential_lease`, `audit_event`, `kill_switch` |
| Memory | `memory`, `embedding`, `adr`, `trace_link` |

## 2. Execution

### run
Implemented by migration `0012_run_state`, with pending-dispatch fields added by `0018_pending_dispatch`
and the cancellation intent added by `0022_run_cancel`.

| column | type | notes |
|---|---|---|
| id | text pk | the run id, taken from the request |
| kind | text | research/concept/spec/arch/build/verify/release/operate/improve/portfolio |
| actor | text | who requested the run; carried onto every event |
| product_id | text | nullable, for portfolio-wide runs |
| status | text | pending/running/succeeded/failed/**unresolved**/**canceled** — `unresolved` means the outcome is unknown, not that it failed; `canceled` means an operator asked the run to stop (see below) |
| attempt | integer | the delivery number that last started it (BullMQ's `attemptsMade`) |
| reason | text | why it ended in a non-succeeded state |
| requested_at | timestamptz | written by the producer **before** the job is enqueued |
| started_at, finished_at | timestamptz | |
| cancel_requested_at | timestamptz | when a cancellation was asked for; `NULL` means none has been. Set by `0022_run_cancel`, so every older row reads "no intent" |
| cancel_requested_by | text | the authenticated principal that asked; nullable for a row written before the column existed |
| cancel_reason | text | the operator's reason, when one was given; `NULL` is "none stated", never an invented one |
| dispatch_request, dispatch_options | jsonb | pending request snapshot and retry options; cleared when execution starts |
| dispatch_queue | text | queue authorized to recover the pending request; retained after start |
| dispatch_attempted_at | timestamptz | last confirmed dispatch attempt while pending; cleared at start |
| dispatch_fingerprint | text | SHA-256 of the exact serialized request, retained for internal duplicate detection |

The request and intent are inserted together before enqueueing; a worker can retry a pending request
on its designated queue. Historical rows with no payload cannot be reconstructed. Request data can
include sensitive task content: database access and retention must be treated accordingly. The
retained fingerprint is not encryption and can reveal low-entropy input to a database reader.
The executor updates the row. The reconciler reports old unfinished runs in their event timelines;
age alone cannot establish whether a job is lost or a worker has died, so it does not automatically
write a terminal verdict. An abandoned run can remain pending or running until investigated.

**Cancellation is intent, not an outcome.** `0022_run_cancel` writes the three `cancel_*` columns and
one `run.cancel_requested` event in a single transaction, under a row lock, and touches no other table:
no `stage_effect` row is released, completed, deleted or re-owned. The status CHECK was widened to admit
`canceled` in the same migration that gives it a producer. `canceled` is written only where the attempt
can attest that it stopped — before any stage started (a queued run) or after a stage already running
settled on its own terms — and never because a call was aborted; the verdict is a statement that the run
was asked to stop, not that an effect was undone. While a stage body runs, the executor polls
`cancel_requested_at` on this row every 250 ms (`CANCEL_POLL_INTERVAL_MS`) and aborts the model or
sandbox call that is in flight; that abort leaves the stage `unresolved` with its claim retained, so a
run whose call was cut short stays `unresolved` for a human to close. A pending run keeps its retained
dispatch payload, so the recovery dispatcher can still deliver it; the executor's boundary then records
`canceled` without running a stage body, and the row is no longer `pending`, so it is never dispatched
twice.

**Designed but not implemented:** `parent_run_id`, `budget_id` and `trace_id` are not columns of the
implemented table, and `blocked_on_approval` is not among the statuses its `CHECK` allows. The design
predates the implementation.

### stage
**Designed only — there is no `stage` table.** Stage state exists as `event_log` rows and as the
`StageResult` values the executor returns; `stage_effect` (below) is the only per-stage table that is
persisted.

| column | type | notes |
|---|---|---|
| id | uuid pk | |
| run_id | uuid fk run | |
| key | text | e.g. `1.5`, `4.11` — matches ROADMAP |
| status | text | |
| input_ref | jsonb | artifact refs |
| output_ref | jsonb | artifact refs |
| gate_result | jsonb | pass/fail + evidence |

### stage_effect
| column | type | notes |
|---|---|---|
| run_id | text | part of the pk |
| stage_key | text | part of the pk |
| effect_key | text | part of the pk |
| detail | text | what the effect was |
| claimed_at | timestamptz | when the claim was taken, before the effect ran |
| applied_at | timestamptz | null while claimed — a null here is a **stalled** attempt, not a licence to re-apply |
| owner_token | text | the attempt that owns the claim; null on rows written before `0019` |

Migrations `0011_stage_effect_ledger`, `0019_effect_claim_owner` and `0021_stage_effect_epoch_guard`.
The claim is the serialization point: a redelivered job loses the insert and skips the body
(`stage.idempotent_replay`); a body that failed releases the claim so a retry can re-attempt. Semantics
are at-most-once, which is why a stalled claim is surfaced rather than silently retried.

Each executor attempt claims with its own `owner_token`, and `complete`/`release` match it, so an
earlier attempt cannot complete or delete a claim a later attempt recreated. Rows with a null
`owner_token` predate `0019`: they remain stalled and cannot be completed or released, because an
unknown old claim must not be reassigned automatically. The token fences **ledger mutations between
attempts only** — it is not a lease and does not fence an external side effect that already ran.

Writing the table at all requires attesting this build's epoch. `0021_stage_effect_epoch_guard` installs a
`BEFORE INSERT OR UPDATE OR DELETE` row trigger that raises unless the session setting
`buildasaas.effect_epoch` equals `0021_stage_effect_epoch_guard`; `PostgresEffectLedger` sets it with
`set_config(…, is_local => true)` inside the transaction of every `claim`/`complete`/`release`, so it is
scoped to that transaction and cannot leak to the next user of a pooled connection. A build that predates
the epoch sets nothing, so its writes fail loudly instead of completing or deleting a claim a current
attempt owns (FA-049). Reads are unaffected: historical rows stay readable, and the `owner_token` filter
above is still what stops a new attempt from taking over a pre-`0019` claim. The guard is an
**attestation, not a fence**: a writer that deliberately sets the value, or a role that owns the table and
can drop the trigger, is not stopped — what it removes is the silent case, an older build corrupting a
current attempt's claim.

Rollout: `0019` is additive, but older code does not understand the token filter, and `0021` refuses any
write that does not attest the epoch. Do not run old and new workers concurrently through this boundary:
an old worker's `complete` does not check `owner_token` and could complete a newer worker's claim, and
once `0021` is applied its own claim raises. Drain the old workers before deploying the new build; the
worker enforces this with a boot-time drain check (§2.1), which uses the same epoch as the guard — so a
rolled-back binary no longer shares the queue *and* cannot write the table.

#### Operator recovery of stalled work

The system never decides on its own that a claim or a run is dead. `PostgresRunStore` exposes an
operator path instead:

| operation | shape | effect |
|---|---|---|
| `listStalledEffects(limit)` | read | every `stage_effect` row with `applied_at IS NULL`, oldest first, with its `owner_token` (null for a pre-`0019` row) |
| `listUnfinished(olderThanMs)` | read | every `run` row still `pending`/`running` |
| `resolveStalled(runId, {status, reason, evidence})` | write | records `failed` or `unresolved` on one unfinished run under `SELECT … FOR UPDATE`, with `run.recovery_resolved` in the same transaction |
| `escalateStalledClaim(key, {reason, evidence})` | write | appends `effect.claim_escalated` for one stalled claim and **does not touch the row** |
| `PostgresEffectLedger.resolveClaim(key, outcome, evidence, actor)` | write | resolves one claim: `applied` sets `applied_at`; `not-applied` **deletes the stalled row** (a re-arm) — see below |

Every write requires `evidence.workStopped === true` plus a non-empty `evidence.reference`, checked
both in the wire contract (`ResolveStalledRunBodySchema`, where `workStopped` is the literal `true`)
and again in the store, so a caller cannot hand-set a verdict by omitting the attestation. `succeeded`
is not an accepted verdict: an operator cannot attest that work succeeded.

What it deliberately does **not** do:

- Apart from `resolveClaim`, it never re-applies an effect and never deletes, completes or re-owns a
  claim. A claim whose effect may have run stays exactly as it is, because the ledger's at-most-once
  rule is the only protection there is. A pre-`0019` claim with a null `owner_token` stays unowned:
  reassigning it would let a new attempt re-run an effect whose outcome is unknown.
- It does not fence a live worker. If one is still running the stage, its next guarded `run` update
  fails (the row is terminal) and it records a deferred delivery; an effect it has already started is
  outside anything this path can stop. The evidence field exists precisely because the operator, not
  the system, has to establish that the work has stopped.
- Resolving a `pending` run clears its retained `dispatch_request`/`dispatch_options`, so the recovery
  dispatcher cannot submit it afterwards.

#### Re-arming a claim: an operator override of at-most-once

`resolveClaim` is the one write that may remove an unapplied claim without an owner token, and it is
therefore the one place where the ledger accepts a human's word instead of a fact:

- `outcome = 'applied'` sets `applied_at` when it is null. The row is never deleted, and a later attempt
  reads `already-applied`.
- `outcome = 'not-applied'` deletes the row **only if `applied_at IS NULL`**, under `SELECT … FOR
  UPDATE`, and the next `claim` inserts a fresh row with **its own** owner token. A concurrent
  completion that lands first sets `applied_at`; the row is then not deleted and the call reports
  `already-applied`.
- Anything else — no evidence, an empty `reference`, no actor, an `unknown` outcome — is refused before
  a row is read.

**This can duplicate an effect.** Nothing in the system verifies the attestation: if the operator says
`not-applied` about an effect that actually happened, the next attempt applies it again. Re-arm is
therefore an explicit, audited override of the at-most-once contract, never an automatic action —
reconciliation and every sweep stay read-only, and a re-arm exists in the audit chain as its own event.

### stage_effect_resolution

| column | type | notes |
|---|---|---|
| id | bigserial | pk |
| run_id | text | part of the claim key |
| stage_key | text | part of the claim key |
| effect_key | text | part of the claim key |
| outcome | text | the operator's attestation: `applied` or `not-applied` |
| result | text | what the ledger did with it: `applied`, `already-applied` or `rearmed` |
| evidence | jsonb | `{reference, detail?}` — where the conclusion came from |
| actor | text | the principal that attested; non-empty |
| at | timestamptz | when the resolution was recorded |

Migration `0023_effect_claim_resolution`. Append-only in the database, not only in code: a trigger
refuses `UPDATE` and `DELETE`, because a resolution is evidence and evidence that can be rewritten is
not evidence. It exists in its own table precisely because a re-arm deletes the `stage_effect` row: this
is what survives it. `outcome` and `result` are separate on purpose — an operator's `not-applied`
attested against a claim that turned out to be applied is recorded as `already-applied`, so a
mis-attestation stays visible instead of reading as a successful resolution.

### 2.1 Worker drain check across the effect-claim epoch

The token filter is new code: an old worker's `complete`/`release` ignores `owner_token`. A drain
check therefore runs before the worker starts consuming, and refuses to boot while another generation
may still be attached to the queue:

- `apps/worker/src/drain.ts` asks the queue for the number of live worker connections
  (`Queue.getWorkers`) and of `active` jobs, and refuses when either is above zero. `getWorkers`
  reports *connected* clients, so a killed worker's registration disappears with its socket; a job it
  held stays `active` until the lock expires, which the check also refuses.
- The epoch is recorded once in `worker_epoch` (migration `0020_worker_epoch`). The check is enforced
  while the stored epoch differs from this build's (`EFFECT_CLAIM_EPOCH`, which is the ledger's
  `EFFECT_WRITE_EPOCH` — the same value `0021_stage_effect_epoch_guard` requires of every write), then
  the build adopts the epoch and later boots of the same build skip it, so ordinary scale-out is not
  blocked. `WORKER_DRAIN_CHECK=always` enforces it on every boot.
- Deploy order: (1) stop the old workers and let the queue drain; (2) start the new build, which
  refuses while it sees a live worker or an active job; (3) scale out. A rollback to a pre-`0019` build
  is not safe, and it is now **detected twice**: the epoch no longer matches, so the drain check runs
  again on the way forward, and once `0021` is applied the old build's own `stage_effect` writes raise
  instead of succeeding silently. Rolling back past `0021` still requires reverting the migration (a
  deliberate `DROP TRIGGER`), which is a schema decision, not a redeploy.

### agent_invocation
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| stage_id | uuid fk stage | |
| agent | text | role name |
| model_tier | text | L/M/S |
| prompt_version_id | uuid fk prompt_version | versioned prompt artifact |
| model_version | text | concrete model resolved from tier |
| temperature | numeric | |
| seed | bigint | |
| trust_input | text | untrusted/trusted (Rule of Two) |
| tools_used | text[] | |
| tokens_in, tokens_out | int | |
| cost | numeric(12,6) | |
| outcome | text | |
| span_id | text | OTel |

### model_call
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| invocation_id | uuid fk agent_invocation | |
| provider | text | anthropic/openai/google/local |
| model | text | |
| model_version | text | exact version, for reproducibility |
| tokens_in, tokens_out | int | |
| cached | boolean | cache hit; also the determinism boundary (replay) |
| latency_ms | int | |
| cost | numeric(12,6) | |
| prompt_hash | text | cache key |

### model_unknown_usage

Migrations `0024_model_unknown_usage` and `0026_model_reservation_precision`. One row per **invoked provider attempt whose usage nobody
reported**, written through the gateway's optional `unknownUsageSink`; the Postgres implementation is
`packages/memory/src/unknown-usage-store.ts`.

| column | type | notes |
|---|---|---|
| id | bigserial pk | |
| provider | text | anthropic/openai/google/local |
| model | text | |
| route | text | route key (`provider\|model`), so a read can group by route |
| tier | text | L/M/S, asserted in the schema |
| reason | text | `usage-not-reported` / `attempt-failed` / `caller-aborted` / `stream-terminated`, asserted in the schema |
| estimated_tokens | integer | the token reservation taken before the call — an estimate |
| estimated_usd | numeric nullable | the cost reservation; NULL when no per-route cost cap was configured |
| latency_ms | integer | |
| prompt_version | text | |
| run_id | text | nullable: the run the caller attributed the call to |
| stage | text | nullable |
| at | timestamptz | when the gateway observed the attempt end |

It is a **record, not a hold** (FA-024). The gateway's token and cost reservations stay in its process
and a restart forgets them; this row is what survives. Every number in it is an estimate or a
reservation upper bound, and no row is added to the priced ledger or reconciled against a cost cap.
Reads are paged (`list`, newest first, `limit` capped) and indexed by `at` and by `(run_id, at)`.
There is no automatic retention: how long an unaccounted attempt is kept is an operator's decision.

### model_reservation_hold

Migrations `0025_model_reservation_hold` and `0026_model_reservation_precision`. One row per **reservation hold taken before a provider
attempt**, written through the gateway's optional `reservations` store; the Postgres implementation is
`packages/memory/src/reservation-store.ts`.

| column | type | notes |
|---|---|---|
| id | text pk | the store's own id, returned to the gateway by `open` |
| route | text | route key (`provider\|model`), the identity the per-route cost cap is kept under |
| provider | text | anthropic/openai/google/local, asserted in the schema |
| model | text | |
| estimated_tokens | integer | the token reservation taken before the call — an estimate |
| estimated_usd | numeric nullable | the cost reservation; NULL when no per-route cost cap was configured |
| run_id | text | nullable: the run the caller attributed the call to |
| stage | text | nullable |
| status | text | `open` / `settled` / `released`, asserted in the schema |
| actual_tokens | integer nullable | what the provider reported; NULL while the outcome is unknown |
| actual_usd | numeric nullable | the cost those tokens price at; NULL while the outcome is unknown |
| created_at | timestamptz | when the hold was opened |
| settled_at | timestamptz nullable | the settle or release; NULL while the hold is open |

A hold **is** a hold, and it is the difference between this table and `model_unknown_usage`: the worker
reads every `open` row at boot and re-applies its `estimated_usd` to the per-route cost caps
(`ProviderCostCaps.recover`, indexed by `(status, created_at)`), so a restart starts with less headroom
instead of restored headroom. A settled row records the reported usage; a released row records nothing,
because the attempt never reached the provider. A row leaves `open` at most once — the store's UPDATE
is guarded by `status = 'open'`, and a settled row must carry its actuals (a schema constraint). There
is no append-only trigger here for that reason, unlike `stage_effect_resolution`.

Migration `0026` removes the six-decimal scale limit from these USD columns and the unknown-usage
estimate. It preserves stored values but cannot recover digits that earlier writes already rounded.
The DDL needs table locks; assess and schedule the migration for the target environment.

It is a **reservation, not an invoice** (FA-024, readiness gap 7). Neither number is established
against a provider's statement, a stale open row conservatively keeps its route's headroom reserved
until an operator resolves it, and nothing here is exactly-once accounting: a process that dies after
the provider answered and before `settle` leaves an open row. The token budget is still process-local
where a worker does not configure one.

## 3. Knowledge

### source
`id · category(market/industry/competitor/regulation/community/review/trend/job) · url · reliability(0..1) · fetched_count · created_at`

### raw_doc
`id · source_id · content_ref(object storage) · content_hash · fetched_at`

### record
`id · raw_doc_id · type(competitor/price/feature/complaint/regulation) · entities jsonb · evidence_ref · confidence`

### problem
`id · cluster_id · summary · frequency int · severity(0..1) · embedding vector · evidence_refs uuid[]`

### signal
`id · problem_id · axes jsonb (demand, trend_velocity, willingness_to_pay, incumbency_weakness) · score numeric · rubric_version`

### opportunity
`id · title · problem_ids uuid[] · market · weakness · evidence_bundle_ref · score· created_at`

### concept
`id · opportunity_id · title · value_prop · why_now · user · status(candidate/filtered/scored/shortlisted/selected/rejected)`

### score
`id · concept_id · axes jsonb (13 axes) · weights_ref · total numeric · evidence_refs uuid[]`

The 13 axes: market_size, competition, differentiation, feasibility, complexity,
dev_cost, infra, monetization, cac_difficulty, retention, ops_risk, legal, scalability.
Weighting is versioned (`weights_ref`) so rankings are reproducible.

### dissent
`id · concept_id · critic_agent · failure_modes jsonb · kill_criteria jsonb · disconfirming_evidence · unresolved boolean`

## 4. Product

### requirement
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| product_id | uuid fk product | |
| kind | text | functional/nonfunctional |
| statement | text | |
| priority | text | must/should/could |
| acceptance_criteria | jsonb | testable |
| status | text | proposed/accepted/implemented/verified/rejected |

### component
`id · product_id · name · responsibility · interfaces jsonb · requirement_ids uuid[]`

### Others
- `spec_section` — `id · product_id · key · content · reviewer_agent · status`
- `persona`, `job`, `journey`, `workflow_def` — as described in ROADMAP Phase 3
- `api_contract` — `id · component_id · method · path · authz · request_schema · response_schema · errors jsonb`
- `data_table` — `id · product_id · name · ddl_ref · migration_id`

## 5. Verification

- `test_case` — `id · product_id · kind(unit/integration/e2e/regression/property/load/stress/security/a11y/compat/migration/recovery/adversarial) · requirement_ids uuid[] · spec_ref · status`
- `test_run` — `id · test_case_id · build_id · result · duration_ms · artifacts_ref · flake_count`
- `defect` — `id · product_id · severity · root_cause · status · evidence_ref`
- `fix_candidate` — `id · defect_id · description · eval_result jsonb · chosen boolean` (competing fixes)
- `audit_finding` — `id · product_id · category · severity · status · rationale`
- `review` — `id · product_id · kind(code/architecture/security/dependency/infra/data_model/release) · verdict · blocking_issues jsonb`

## 6. Delivery

Design of record, marked with what actually exists. Migration `0013_deployment` added the only table in
this section that is implemented; the rest are still design.

- `repo` — `id · product_id · remote · default_branch · created_at` — *not implemented*
- `build` — `id · repo_id · commit_sha · status · ci_url · duration_ms` — *not implemented*
- `artifact` — `id · build_id · kind(container/package/report) · storage_ref · hash · trust_label · provenance_ref · prompt_version_id` — *not implemented*
- `deployment` — **implemented** (migration `0013_deployment`): `id · run_id · project_id · environment(development/staging/production) · service · release_id · artifact_id · digest · source · release_verified · verification_ref · strategy · rollback_of · mechanism(traffic-switch/redeploy-artifact) · state · reason · provider · provider_deployment_id · findings jsonb · verification jsonb · created_at · updated_at`. Two constraints carry meaning: a partial unique index makes at most one deployment per `(project, environment, service, release_id, digest)` in flight at a time, and the state list distinguishes a refusal (`rejected`) and a drawn-out human decision (`blocked`) from a failure. See `docs/DEPLOYMENT.md`.
- `release` — `id · product_id · version · notes_ref · flags jsonb · rolled_back boolean` — *not implemented*
- `migration` — `id · product_id · version · direction(up/down) · applied_at · reversible boolean` — *not implemented* (the generated-product migrations live in `impl_migration`)

## 7. Operations

- `metric` — `id · product_id · name · definition · target · kind(product/engineering)`
- `metric_point` — `id · metric_id · at · value · dimensions jsonb`
- `slo` — `id · product_id · sli · target · window`
- `alert` — `id · slo_id · condition · severity · state`
- `incident` — `id · product_id · severity · detected_at · resolved_at · cause_ref · correlated_change_ref · mitigation jsonb`
- `experiment` — `id · product_id · hypothesis · variant_a · variant_b · metric_id · status`
- `experiment_result` — `id · experiment_id · winner · effect_size · confidence · decision`

## 8. Governance

- `approval` — `id · run_id · stage_id · gate_key · operations · required_roles · outcome · actor · rationale · raised_at · decided_at · latency_ms`. Migration `0027_approval_latency_bigint` widens `latency_ms` from integer to bigint; the store converts the driver's bigint string to a safe JavaScript integer and rejects unsafe values. Existing values are preserved.
- `policy_decision` — `id · actor · action · resource · result(allow/deny/require_approval) · reason · context jsonb · at`
- `budget` — `id · scope(run/product/portfolio) · scope_ref · limit_amount · currency · period · token_limit · step_limit · breaker_state`
- `budget_entry` — `id · budget_id · amount · kind(model/infra/other) · phase · ref · at`
- `credential_lease` — `id · credential_ref · agent · scope · issued_at · expires_at · revoked_at`
- `audit_event` — `id · seq bigserial · actor · type · payload jsonb · prev_hash · hash` (append-only, hash-chained)
- `kill_switch` — `id · scope(global/product/agent) · scope_ref · enabled · reason · at`

## 9. Memory

- `memory` — `id · kind(episodic/semantic/procedural) · ref · summary · source_run_id · provenance_ref · trust_label · project_id · ttl_at · consolidated_from uuid[] · created_at`
- `embedding` — `id · memory_id · vector vector(N) · model · dims`
- `adr` — `id · number · title · status(proposed/accepted/superseded) · context · decision · consequences · alternatives jsonb`
- `trace_link` — `id · from_type · from_id · to_type · to_id · relation` (backbone: requirement→component→test_case→deployment→metric→outcome)

Migration `0014_knowledge_project_scope` (implemented) added `memory.project_id` and the
`knowledge_item_project (project_id, layer)` and `memory_project (project_id)` indexes — the columns
and indexes behind R62. Both `memory` reads and `MemoryGovernor.retrieve` are now scoped by project,
and an unscoped read returns the shared layers only (`global`/`external`) or, for the flat `memory`
table, rows that belong to no project. See `docs/MEMORY.md` §6 and `docs/adr/0011-retrieval-project-scope.md`.

Migration `0015_knowledge_item_checks` (implemented) adds `CHECK` constraints to
`knowledge_item.layer`, `knowledge_item.status` and `knowledge_item.scope`, so a value outside the
documented union is refused by the database rather than trusted from a TypeScript cast. It is guarded
by `pg_constraint` existence checks, so applying it to a database whose table already carries the
constraints is a no-op. See `docs/MEMORY.md`.

Migration `0016_control_plane` (implemented) serves the operator's reads in `apps/api`: an
`event_log_run ((payload->>'runId'), seq)` index for a run's timeline, `event_log_type (type, seq)`
for the alert list, a partial `approval_pending` index for the approvals inbox, and a new table
`alert_ack` — `alert_seq (PK, → event_log.seq) · acked_by · acked_at`. Acknowledging an alert writes
its own row; the hash-chained `event_log` row that raised the alert is never rewritten. See
`docs/API.md`.

Migration `0017_event_log_tip` (implemented) adds `event_log_tip` — `id (PK, always 1) · seq · hash` —
the chain's head, written in the same transaction as every `event_log` append and seeded from the
current head when applied. `PostgresEventLog.verify` anchors on it: a `max(seq)` read from
`event_log` itself falls with a deleted tail, so it could never detect one, whereas the recorded tip
still names the removed head. Rows present with no tip also read as broken. The check is that the
recorded tip is *in* the chain (that seq, that hash), not that it is the last row, so rows appended by an
instance still running pre-0017 code during a rolling deploy do not raise a false tampering alarm.

## 10. Indexing & retention

- pgvector: HNSW index on `embedding.vector`; cosine distance.
- `audit_event`, `metric_point`, `model_call`: time-partitioned; retention per policy.
- `model_unknown_usage` and `model_reservation_hold`: not partitioned, indexed for the reads they
  actually serve (newest-first paged reads; open holds oldest first for the boot recovery read).
  Neither is pruned automatically: an unaccounted attempt and an unresolved hold are an operator's
  decision, and an open hold keeps headroom reserved until it is settled or released.
- `raw_doc` content in object storage; DB stores ref + hash.
- PII-tagged columns are redacted at write per policy; access is audited.

## 11. Trust, provenance & evaluation

- `provenance` — `id · artifact_id · source_kind · source_url · ingested_at · taint(trusted/untrusted)`
- `prompt_version` — `id · prompt_hash · template_ref · model_tier · created_at`
- `eval_case` — `id · agent · input_ref · expected_ref · rubric_ref`
- `eval_run` — `id · eval_case_id · judge_model · judge_version · score · kappa_ref · at`
- `tool_registry_entry` — `id · name · description_hash · approved_at · approved_by` (defeats tool poisoning and rug-pull)

Cross-cutting fields added to existing entities: `artifact.trust_label` / `provenance_ref` /
`prompt_version_id`; `agent_invocation.prompt_version_id` / `model_version` / `temperature` /
`seed` / `trust_input`; `model_call.model_version`; `budget.token_limit` / `step_limit` /
`breaker_state`; `budget_entry.phase`; `memory.provenance_ref` / `trust_label` / `ttl_at` /
`consolidated_from`. Trust labels propagate across agent handoffs and gate tool calls (see
`docs/POLICY-AND-GOVERNANCE.md` §10 and `docs/ARCHITECTURE-IMPROVEMENTS.md` §2–3).
