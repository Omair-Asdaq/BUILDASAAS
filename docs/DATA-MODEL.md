# Data Model — Autonomous SaaS Builder

Postgres is the system of record. pgvector provides semantic recall. The event log is
append-only and hash-chained. All identifiers are UUIDv7 unless noted. Timestamps are
`timestamptz` (UTC).

The latest migration is `0023_approval_feedback` (`approval.feedback` and `approval.plan_text`, so a `revise`
decision's instruction and an `edit-plan` decision's authored plan are stored with the decision that carried
them; the `outcome` CHECK is widened to admit `revise`).
`0022_deployment_endpoint` records the loopback address a deployed product answers on, so the console's
`/apps/<projectId>/` proxy resolves a project to a recorded port rather than guessing one.
`0021_knowledge_embedding_local` holds 384-dimension local-model vectors;
`0020_knowledge_embedding` holds the 1536-dimension gateway vectors; `0019_phase_run_artifacts`
adds `phase_run` (full per-phase JSON + gate) and `ver_test_case.expectation`. The phase pipeline
writes both the normalized projection and these artifacts; see §1.1.

## 1. Entity overview

| Group | Entities |
|---|---|
| Execution | `run`, `workflow`, `stage`, `task`, `agent_invocation`, `model_call` |
| Knowledge | `source`, `raw_doc`, `record`, `problem`, `signal`, `opportunity`, `concept`, `score`, `dissent` |
| Product | `product`, `spec_section`, `persona`, `job`, `journey`, `workflow_def`, `requirement`, `component`, `api_contract`, `data_table` |
| Verification | `test_case`, `test_run`, `defect`, `fix_candidate`, `audit_finding`, `review` |
| Delivery | `repo`, `build`, `artifact`, `deployment`, `release`, `migration` |
| Operations | `metric`, `metric_point`, `slo`, `alert`, `incident`, `experiment`, `experiment_result` |
| Governance | `approval`, `policy_decision`, `budget`, `budget_entry`, `credential_lease`, `audit_event`, `kill_switch` |
| Memory | `memory`, `embedding`, `adr`, `trace_link` |

### 1.1 Implemented vs designed-only

Migrations `0001`–`0008` create the whole model, but creation is not use. With `PHASE_PATH=1`,
`packages/pipeline/src/persist.ts` is a production writer for:

- Knowledge: `source`, `raw_doc`, `problem`, `signal`, `opportunity`, `evidence_bundle`.
- Concepts: `concept`, `concept_score`, `dissent`.
- Product: `persona`, `job`, `journey`, `requirement`, `metric`, `pricing_plan`.
- Architecture and implementation: `arch_component`, `arch_api`, `arch_data_table`,
  `impl_build_item`, `impl_migration`.
- Verification and review: `ver_test_case`, `ver_defect`, `ver_review`.
- Operations and growth: `ops_release`, `ops_health_check`, `ops_runbook`, `growth_experiment`,
  `growth_trace_link`, `growth_portfolio`.
- Full artifacts: `phase_run` (`0019`) stores each phase's complete JSON + gate, so fields with no
  column are durable and queryable.

Still not normalized (kept in `phase_run`): `record`, `product`, `spec_section`, `workflow_def`,
`test_run`, `fix_candidate`, `audit_finding`, the monitoring/anomaly/auto-mitigation plans, backlog
and learning records. `knowledge_embedding` (`0020`) is written by `PostgresKnowledgeStore` when an
embedder is configured. A future writer must update this list when it makes another table truthful.

Other production persistence: the run record and hash-chained `event_log`, `stage_effect`, the
research run's artifacts, `knowledge_item` and its evidence/contradiction/retrieval tables, `approval`,
`policy_decision`, `kill_switch`, `alert_ack`, `provenance`, and `deployment`.

## 2. Execution

### run
Implemented by migration `0012_run_state`.

| column | type | notes |
|---|---|---|
| id | text pk | the run id, taken from the request |
| kind | text | research/concept/spec/arch/build/verify/release/operate/improve/portfolio |
| actor | text | who requested the run; carried onto every event |
| product_id | text | nullable, for portfolio-wide runs |
| status | text | pending/running/succeeded/failed/**unresolved** — `unresolved` means the outcome is unknown, not that it failed |
| attempt | integer | the delivery number that last started it (BullMQ's `attemptsMade`) |
| reason | text | why it ended in a non-succeeded state |
| requested_at | timestamptz | written by the producer **before** the job is enqueued |
| started_at, finished_at | timestamptz | |

Written before enqueueing, so a job lost in flight leaves a `pending` row instead of no trace (R55);
updated by the executor, and swept by the reconciler, which resolves anything that never reached a
terminal state (R56).

**Designed but not implemented:** `parent_run_id`, `budget_id` and `trace_id` are not columns of the
implemented table, and `blocked_on_approval` / `canceled` are not among the statuses its `CHECK`
allows. The design predates the implementation.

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

Migration `0011_stage_effect_ledger`. The claim is the serialization point: a redelivered job loses the
insert and skips the body (`stage.idempotent_replay`); a body that failed releases the claim so a retry
can re-attempt. Semantics are at-most-once, which is why a stalled claim is surfaced rather than
silently retried.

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
- `deployment` — **implemented** (migration `0013_deployment`): `id · run_id · project_id · environment(development/staging/production) · service · release_id · artifact_id · digest · source · release_verified · verification_ref · strategy · rollback_of · mechanism(traffic-switch/redeploy-artifact) · state · reason · provider · provider_deployment_id · findings jsonb · verification jsonb · created_at · updated_at`. Two constraints carry meaning: a partial unique index makes at most one deployment per `(project, environment, service, release_id, digest)` in flight at a time, and the state list distinguishes a refusal (`rejected`) and a drawn-out human decision (`blocked`) from a failure. Migration `0022_deployment_endpoint` adds `endpoint_host · endpoint_port`: the loopback address the provider observed the release answering on, `NULL` when the mechanism publishes no port. It is recorded rather than configured, because the only honest answer to "which port is the product on" is the one the provider saw — and the console's `/apps/<projectId>/` proxy reads it, returning `404` rather than guessing when it is absent. See `docs/DEPLOYMENT.md` and `docs/API.md`.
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

- `approval` — `id · run_id · stage_id · gate_key · artifacts_ref · decision(approved/denied/edited/escalated/revise) · actor · rationale · at · feedback · plan_text` (`feedback` and `plan_text`, migration `0023_approval_feedback`, are the two long fields a plan change carries — a `revise` decision's instruction and an `edit-plan` decision's authored plan. `edit-plan` is stored as `edited` so the governance counters read it unchanged; the raw decision is on the `approval.decided` event)
- `policy_decision` — `id · actor · action · resource · result(allow/deny/require_approval) · reason · context jsonb · at · policy_hash` (`policy_hash`, migration `0018_policy_decision_hash`: the `PolicyEngine.policyHash` the decision was made under; null on a row recorded before decisions carried it)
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
