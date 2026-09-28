# Roadmap — Autonomous SaaS Builder

Phases run in order; within a phase, stages run in order unless noted. Each stage
follows the same **stage contract**:

`Goal · Inputs · Agent+Model · Tools · Method · Output · Gate · Policy · Telemetry`

Model tiers: **L** reasoning, **M** mid, **S** small. Gates combine a critic review
with a policy decision; sensitive gates require human approval.

---

## Phase 0 — Foundations

### 0.1 Monorepo & tooling
Goal: one buildable workspace. Agent: DevOps (M). Tools: pnpm, Turborepo, tsc, eslint,
vitest, CI. Method: `apps/` (orchestrator, worker, control-ui), `packages/`
(model-gateway, memory, policy, sandbox, observability, agent-runtime, shared-types),
`infra/`, `docs/`. Output: workspace + CI + strict type/lint config. Gate: clean
install/build/typecheck/lint. Policy: CI has no secrets. Telemetry: CI duration/success.

### 0.2 ModelGateway
Goal: provider-agnostic LLM access with cost control. Agent: Backend (M). Tools:
provider SDKs, tokenizers. Method: `complete/embed/stream`; provider adapters; routing
(tier→provider→fallback); response cache on (model, prompt hash); per-call ledger.
Output: `model_call` records. Gate: same prompt routes across ≥2 providers; forced
failure triggers fallback; ledger balances. Policy: pre-call budget check; short-lived
credentials; never log secrets. Telemetry: per-provider latency/cost/error.

### 0.3 Memory & event log
Goal: persistent truth + semantic recall + decision history. Agent: Backend (M).
Tools: Postgres, pgvector, migrations. Method: normalized schema; append-only
hash-chained event log; embedding table; ADR store. Output: migrations + stores. Gate:
round-trip read/write; similarity recall; tamper-evident log. Policy: PII tagged at
write. Telemetry: write/recall latency.

### 0.4 Policy & Governance engine
Goal: deny-by-default authority. Agent: Security (L). Tools: policy engine, vault,
budget ledger. Method: `authorize()` → allow/deny/require_approval; budgets;
irreversible-op allowlist; kill switch first. Output: `policy_decision` + audit. Gate:
unauthorized/over-budget/unconfirmed-irreversible actions blocked; kill switch halts.
Telemetry: decision counts by action.

### 0.5 Sandbox runner
Goal: isolated execution. Agent: DevOps (M). Tools: Docker/gVisor, overlayfs,
snapshots. Method: ephemeral container, resource+egress limits, task-scoped secrets,
pre/post snapshot, destroy on exit, restore on failure. Output: `sandbox_run`. Gate:
untrusted code contained; egress blocked by default; restore reproduces state. Policy:
no host mounts. Telemetry: resource use, egress attempts.

### 0.6 Observability spine
Goal: end-to-end traceability. Agent: DevOps (M). Tools: OpenTelemetry, metrics/log
stores. Method: span per workflow→stage→agent→tool→model; correlation by runId; KPI
pipelines. Output: trace schema, dashboards, alerts. Gate: one run reconstructable as a
single trace; injected error alerts. Policy: telemetry scrubbed of secrets/PII.

### 0.7 Human control plane
Goal: human approve/deny/override at gates. Agent: Product/Frontend (M). Tools:
Temporal signals, approval UI, notifications. Method: gate = durable timer + signal
wait; UI shows artifacts + evidence + dissent; decision recorded with actor/rationale.
Output: `approval`. Gate: agent blocks until decision; timeout escalates. Policy:
role-restricted approval. Telemetry: gate latency, override rate.

**Gate 0:** one authorized, executed, recorded, fully traced task end-to-end.

---

## Phase 1 — Market Research & Opportunity Discovery

### 1.1 Research goal definition
Goal: bound the search. Inputs: human brief. Agent: Researcher (L). Tools: planning,
memory. Method: decompose into research questions + inclusion/exclusion criteria +
geography/timeframe. Output: `ResearchPlan`. Gate: human approves scope. Policy: budget
ceiling set here. Telemetry: plan size vs budget.

### 1.2 Source enumeration
Goal: locate evidence. Agent: Researcher (L). Tools: web search, directory APIs.
Method: enumerate markets, industries, competitors, regulations, communities, review
sites, trend feeds, job boards. Output: `source` set. Gate: coverage across all
categories. Policy: robots/ToS respected. Telemetry: sources per category.

### 1.3 Collection
Goal: gather raw evidence. Agent: Researcher (S/M). Tools: search/fetch, browser
automation, rate limiter. Method: fetch + render JS + snapshot; hash; retry/backoff.
Output: `raw_doc`. Gate: dedup stable, no unresolved fetch failures. Policy: rate
limits; compliant scope only. Telemetry: fetch success/latency.

### 1.4 Normalization
Goal: raw → structured records. Agent: Data (S). Tools: extractors, validator.
Method: extract entities (competitor, price, feature, complaint, regulation), map to
schema, dedup. Output: `record`. Gate: schema-valid, provenance retained. Policy: PII
redaction. Telemetry: sampled extraction accuracy.

### 1.5 Problem mining
Goal: find recurring pain. Agent: Data (M). Tools: embeddings, clustering. Method:
embed complaints/reviews, cluster, name, count frequency + severity. Output: `problem`.
Gate: clusters coherent (human spot-check). Telemetry: cluster count, evidence/problem.

### 1.6 Signal scoring
Goal: quantify demand. Agent: Analyst (M). Tools: trend/search-volume/pricing APIs.
Method: score demand, trend velocity, willingness-to-pay, incumbency weakness via
versioned rubric. Output: `signal`. Gate: each axis evidence-backed; rubric applied.
Telemetry: score distribution.

### 1.7 Opportunity graph
Goal: relate problems↔markets↔solutions. Agent: Analyst (L). Tools: graph store.
Method: typed edges (causes, competes-with, solves, adjacent-to); find underserved
nodes (high pain, weak incumbents). Output: `opportunity` graph. Gate: graph built; top
underserved identified. Telemetry: graph stats.

### 1.8 Evidence packaging
Goal: defensible claims. Agent: Researcher (M). Tools: citation linker. Method: attach
sources/quotes to each claim and score. Output: `evidence_bundle`. Gate: 100% claims
have ≥1 source. Telemetry: unsourced claim count.

**Gate 1:** ranked, evidence-backed opportunity list approved by a human.

---

## Phase 2 — Concept Generation & Evaluation

### 2.1 Generation — Product (L) · opportunities → `concept` (problem, user, value,
why-now). Gate: ≥N distinct concepts.
### 2.2 Expansion — Product (M) · concept → variants/adjacencies. Gate: each variant
scoreable.
### 2.3 Combination — Product (M) · concepts → merged concepts (feature/market combos).
Gate: no duplicate merges.
### 2.4 Hard filters — Analyst (M) · concept → pass/fail on legal, feasibility, TAM
floor. Gate: only survivors proceed; failures recorded with reason.
### 2.5 Multi-axis scoring — Analyst (M) · concept → 13-axis `score` (market_size,
competition, differentiation, feasibility, complexity, dev_cost, infra, monetization,
cac_difficulty, retention, ops_risk, legal, scalability) with versioned weights. Gate:
every axis evidence-backed; reproducible.
### 2.6 Stress-testing — Critic/red-team (L) · concept → failure modes, kill criteria,
disconfirming evidence. Gate: ≥1 credible kill path per concept.
### 2.7 Ranking & selection — Product + Critic (L) · consensus ranking → shortlist +
`dissent`. Gate: disagreements recorded, not hidden.

**Gate 2:** selected concept approved with explicit dissent record and confidence.

---

## Phase 3 — Product Specification

Lead agents: Product/UX/Data (M). Each stage: produce artifact → critic review → gate.

| Stage | Output | Gate |
|---|---|---|
| 3.1 Personas | `persona{role,goals,constraints,triggers}` | covered target segments |
| 3.2 JTBD | `job{when,i_want,so_i_can,success_metric}` | every persona has jobs |
| 3.3 User journeys | `journey{steps,emotions,friction}` | journeys cover core flows |
| 3.4 Workflows + roles/permissions | `workflow_def` + `role_permission` | least-privilege |
| 3.5 Business rules + edge cases | `rule` + edge-case catalog | edge cases enumerated |
| 3.6 Functional requirements | `requirement{statement,priority,acceptance}` | each testable |
| 3.7 Non-functional requirements | latency/throughput/availability/security/a11y targets | measurable |
| 3.8 Success metrics | `metric` (activation, retention, conversion, revenue, churn) | each has target + source |
| 3.9 Pricing tiers + billing logic | `pricing_plan` + billing state machine (trial→active→past_due→canceled; proration; tax) | state machine complete |
| 3.10 Onboarding + retention loops | flow spec + lifecycle nudges | measurable activation |
| 3.11 Analytics requirements | `analytics_event` taxonomy | events cover metrics |
| 3.12 Support processes + growth loops | support workflow + SLA + referral loops | loops measurable |

**Gate 3:** coherent PRD; every requirement testable; no unresolved conflicts
(conflicts adjudicated and logged).

---

## Phase 4 — Architecture & Design

Lead agents: Architect/Frontend/Backend/DB/DevOps (L/M). Produce → review → gate.

| Stage | Output | Gate |
|---|---|---|
| 4.1 System architecture | component diagram + `component[]` | every requirement → ≥1 component |
| 4.2 Frontend arch | routing, state, rendering, bundle budget | budget met |
| 4.3 Backend/API | `api_contract` (OpenAPI) | authz on every endpoint |
| 4.4 Data model/schema | `data_table` + indexes/constraints | normalization + migration plan |
| 4.5 Auth/authz | identity, sessions, roles→permissions, tenancy | least-privilege verified |
| 4.6 Queues/cache/storage/search | topics, cache keys/TTLs, buckets, index | idempotency defined |
| 4.7 Observability design | SLIs/SLOs, dashboards, alerts | each requirement observable |
| 4.8 Workers + integrations + third parties | job schedules, retries, adapters | failure handling defined |
| 4.9 Infra/CI-CD/envs/secrets/backup-DR/scaling | env topology, pipeline, secret refs, RPO/RTO, autoscale | DR + scaling specified |
| 4.10 Tech selection | chosen libs/services + ADRs | each choice justified |
| 4.11 UI/UX + design system + wireframes + responsive/a11y + states + dashboards/admin/portals | design tokens, component inventory, 4 states per screen, WCAG 2.2 AA | a11y + states complete |
| 4.12 Emails/notifications/docs/dev tooling | templates, notification matrix, generated docs | coverage complete |

**Gate 4:** architecture review passed (security + feasibility critic); TraceLinks
seeded (requirement→component).

---

## Phase 5 — Implementation

Lead agents: Frontend/Backend/DB/DevOps (M). Incremental validation, no big-bang.

| Stage | Output | Gate |
|---|---|---|
| 5.1 Repo init + scaffolding | repo structure, conventions, CODEOWNERS | repo builds |
| 5.2 Dependencies + env config | lockfiles, env schema, `.env.example` | reproducible install |
| 5.3 Backend build | APIs, services, authz, workers | endpoints pass contract tests |
| 5.4 Frontend build | pages, components, states, a11y | a11y checks pass |
| 5.5 Migrations + scripts | versioned migrations, seeds, ops scripts | up/down verified |
| 5.6 IaC + deploy assets | infra defs, Dockerfiles, manifests | plan applies in sandbox |
| 5.7 Docs generation | README, API docs, runbooks from code | docs match code |
| 5.8 Build + local dev env | reproducible local stack | one command up |

**Gate 5:** repo builds, lints, typechecks, runs locally in sandbox.

---

## Phase 6 — Verification & Self-Review

Lead agents: QA/Security (L for security). Each test stage: define → run in sandbox →
record.

| Stage | Method | Gate |
|---|---|---|
| 6.1 Unit | functions/modules | coverage ≥ target; mutation score threshold |
| 6.2 Integration | component boundaries | contracts honored |
| 6.3 E2E | full journeys via browser automation | journeys pass in all UI states |
| 6.4 Regression | prior bug corpus | no re-break |
| 6.5 Property-based | invariants over generated inputs | no counterexample |
| 6.6 Load | expected peak | SLO met |
| 6.7 Stress | beyond peak | graceful degradation; no corruption |
| 6.8 Security | SAST/DAST/dep-scan/secret-scan | no high findings |
| 6.9 Accessibility | WCAG 2.2 AA automated+manual | no violations |
| 6.10 Compatibility | browsers/devices/versions | matrix green |
| 6.11 Migration | upgrade + rollback | data intact, reversible |
| 6.12 Failure-recovery | injected faults | recovery meets RTO |
| 6.13 Simulated validation | synthetic users/workloads + browser automation + controlled experiments | realistic usage passes |
| 6.14 Condition sweep | normal/extreme/malformed/adversarial/concurrent × journey/business-logic/pricing/permissions/data-integrity/observability/reliability/performance/ops | no unhandled failure |
| 6.15 Defect pipeline | failure → root cause → competing fixes → evaluate → patch best → rerun affected → regression sweep → revert if unsafe → refactor/dead-code/dep-upgrade/perf tune | defect closed with evidence; no regression |
| 6.16 Self-audit | code/arch/deps/config/permissions/secrets/data-handling/authn/authz/logging/monitoring/backups/compliance/attack-surface | findings triaged |
| 6.17 Automated reviews | code, architecture, security, dependency, infra, data-model, release | each produces verdict + blocking issues |

**Gate 6:** release review passed; all critical/high defects closed; audit findings
resolved or accepted with rationale.

---

## Phase 7 — Deployment & Operations

Lead agents: DevOps/Ops (M).

| Stage | Output | Gate |
|---|---|---|
| 7.1 Staging | staging env mirrors prod config | smoke passes |
| 7.2 Safe migrations | expand/contract, backward-compatible | rollback verified |
| 7.3 Release | strategy chosen by risk (canary/blue-green/rolling/flagged) | progressive rollout healthy |
| 7.4 Health checks | readiness/liveness + synthetic checks | green post-deploy |
| 7.5 Infra monitoring | uptime/latency/throughput/resources/errors/logs/traces/dependency-failures/security-events | alert thresholds active |
| 7.6 Product analytics | activation/retention/conversion/churn/revenue/support/feature-usage/feedback/channels/unit-economics dashboards | dashboards live |
| 7.7 Anomaly/regression detection | statistical + threshold | correlates with recent changes |
| 7.8 Incident correlation + diagnosis | traces/logs/metrics/changes combined | probable cause identified |
| 7.9 Auto-mitigation | scale/restart/rollback/disable-feature within policy | mitigation succeeds; human notified |
| 7.10 Runbooks + incident knowledge | generated + updated post-incident | feeds memory |

**Gate 7:** production healthy; rollback path proven; on-call alerted on simulated
incident.

---

## Phase 8 — Growth & Continuous Improvement

Lead agents: Data/Growth, Product, Ops (M); Critic (L). Loops back to Phase 1.

| Stage | Output | Gate |
|---|---|---|
| 8.1 Post-launch competitor research | refreshed competitive intel | diff vs prior recorded |
| 8.2 Opportunity/threat discovery | new opportunities, missing features, threats, pricing/market shifts | evidence-backed |
| 8.3 Experiments | A/B tests, variants, alternative implementations, controlled experiments | hypotheses + metrics defined |
| 8.4 Measure → reprioritize | experiment outcomes update backlog weights | decision recorded |
| 8.5 Improve | onboarding/UX/perf/reliability/pricing/conversion/retention/infra/ops | measured improvement |
| 8.6 Maintain | docs/changelogs/release notes/tests/deps/migrations/IaC/dashboards/alerts/runbooks | currency checks pass |
| 8.7 Learn | failures/incidents/tests/behavior/support → persistent memory | memory updated |
| 8.8 Backlog | engineering + product tasks from evidence | prioritized |
| 8.9 Traceability | requirement→code→test→deploy→metric→outcome | chain queryable |
| 8.10 Portfolio | expand/simplify/redesign/reposition/reprice/integrate/discontinue | decision + rationale |
| 8.11 Multi-agent coordination | spawn, cross-check, detect disagreement, request evidence, reconcile, validate | no artifact accepted without review |
| 8.12 Safety of change | impact/risk pre-estimation, isolated sandboxes, prod snapshots, auto-restore | high-risk ops reversible |

**Gate 8:** loop produces new evidence-backed requirements that re-enter Phase 1; memory
and traceability updated.

---

## Milestone exit criteria (summary)

| Milestone | Exit |
|---|---|
| M0 Foundations | traced, authorized task end-to-end |
| M1 Research | approved ranked opportunity list |
| M2 Concepts | approved selected concept with dissent record |
| M3 Spec | coherent, testable PRD |
| M4 Architecture | reviewed architecture; TraceLinks seeded |
| M5 Build | repo builds/runs in sandbox |
| M6 Verify | release review passed; critical/high defects closed |
| M7 Operate | healthy in production; proven rollback |
| M8 Improve | new requirements feed Phase 1 |
