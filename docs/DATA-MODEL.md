# Data Model — Autonomous SaaS Builder

Postgres is the system of record. pgvector provides semantic recall. The event log is
append-only and hash-chained. All identifiers are UUIDv7 unless noted. Timestamps are
`timestamptz` (UTC).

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

## 2. Execution

### run
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| product_id | uuid fk product | nullable for portfolio-wide runs |
| kind | text | research/concept/spec/arch/build/verify/release/operate/improve/portfolio |
| status | text | pending/running/blocked_on_approval/succeeded/failed/canceled |
| parent_run_id | uuid fk run | nullable |
| budget_id | uuid fk budget | |
| started_at, ended_at | timestamptz | |
| trace_id | text | OTel root span |

### stage
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| run_id | uuid fk run | |
| key | text | e.g. `1.5`, `4.11` — matches ROADMAP |
| status | text | |
| input_ref | jsonb | artifact refs |
| output_ref | jsonb | artifact refs |
| gate_result | jsonb | pass/fail + evidence |

### agent_invocation
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| stage_id | uuid fk stage | |
| agent | text | role name |
| model_tier | text | L/M/S |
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
| tokens_in, tokens_out | int | |
| cached | boolean | |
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

- `repo` — `id · product_id · remote · default_branch · created_at`
- `build` — `id · repo_id · commit_sha · status · ci_url · duration_ms`
- `artifact` — `id · build_id · kind(container/package/report) · storage_ref · hash`
- `deployment` — `id · product_id · environment(staging/prod) · release_id · strategy · status · health jsonb`
- `release` — `id · product_id · version · notes_ref · flags jsonb · rolled_back boolean`
- `migration` — `id · product_id · version · direction(up/down) · applied_at · reversible boolean`

## 7. Operations

- `metric` — `id · product_id · name · definition · target · kind(product/engineering)`
- `metric_point` — `id · metric_id · at · value · dimensions jsonb`
- `slo` — `id · product_id · sli · target · window`
- `alert` — `id · slo_id · condition · severity · state`
- `incident` — `id · product_id · severity · detected_at · resolved_at · cause_ref · correlated_change_ref · mitigation jsonb`
- `experiment` — `id · product_id · hypothesis · variant_a · variant_b · metric_id · status`
- `experiment_result` — `id · experiment_id · winner · effect_size · confidence · decision`

## 8. Governance

- `approval` — `id · run_id · stage_id · gate_key · artifacts_ref · decision(approved/denied/edited) · actor · rationale · at`
- `policy_decision` — `id · actor · action · resource · result(allow/deny/require_approval) · reason · context jsonb · at`
- `budget` — `id · scope(run/product/portfolio) · scope_ref · limit_amount · currency · period`
- `budget_entry` — `id · budget_id · amount · kind(model/infra/other) · ref · at`
- `credential_lease` — `id · credential_ref · agent · scope · issued_at · expires_at · revoked_at`
- `audit_event` — `id · seq bigserial · actor · type · payload jsonb · prev_hash · hash` (append-only, hash-chained)
- `kill_switch` — `id · scope(global/product/agent) · scope_ref · enabled · reason · at`

## 9. Memory

- `memory` — `id · kind(episodic/semantic/procedural) · ref · summary · source_run_id · created_at`
- `embedding` — `id · memory_id · vector vector(N) · model · dims`
- `adr` — `id · number · title · status(proposed/accepted/superseded) · context · decision · consequences · alternatives jsonb`
- `trace_link` — `id · from_type · from_id · to_type · to_id · relation` (backbone: requirement→component→test_case→deployment→metric→outcome)

## 10. Indexing & retention

- pgvector: HNSW index on `embedding.vector`; cosine distance.
- `audit_event`, `metric_point`, `model_call`: time-partitioned; retention per policy.
- `raw_doc` content in object storage; DB stores ref + hash.
- PII-tagged columns are redacted at write per policy; access is audited.
