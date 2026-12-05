export interface Migration {
  id: string;
  sql: string;
}

/**
 * Migrations kept in code so they are versioned with the store and never lost to
 * packaging. A dedicated migration tool can replace this runner later.
 *
 * `event_log` is the write source of truth (CQRS); `memory`/`embedding`/`provenance`/`adr`
 * are the queryable projections (`docs/ARCHITECTURE-IMPROVEMENTS.md` §5.2).
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    id: '0001_init',
    sql: `
CREATE EXTENSION IF NOT EXISTS vector;

-- Append-only, hash-chained event log (tamper-evident).
CREATE TABLE IF NOT EXISTS event_log (
  seq        bigserial PRIMARY KEY,
  actor      text NOT NULL,
  type       text NOT NULL,
  payload    jsonb NOT NULL,
  prev_hash  text NOT NULL,
  hash       text NOT NULL,
  at         timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS provenance (
  id          uuid PRIMARY KEY,
  artifact_id text NOT NULL,
  source_kind text NOT NULL,
  source_url  text,
  ingested_at timestamptz NOT NULL,
  taint       text NOT NULL CHECK (taint IN ('trusted','untrusted'))
);

CREATE TABLE IF NOT EXISTS memory (
  id                uuid PRIMARY KEY,
  kind              text NOT NULL CHECK (kind IN ('episodic','semantic','procedural')),
  summary           text NOT NULL,
  source_run_id     text,
  provenance_ref    uuid REFERENCES provenance(id),
  trust_label       text NOT NULL CHECK (trust_label IN ('trusted','untrusted')),
  pii               boolean NOT NULL DEFAULT false,
  ttl_at            timestamptz,
  consolidated_from uuid[] NOT NULL DEFAULT '{}',
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS embedding (
  id         uuid PRIMARY KEY,
  memory_id  uuid NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  vector     vector(1536) NOT NULL,
  model      text NOT NULL,
  dims       integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS embedding_hnsw
  ON embedding USING hnsw (vector vector_cosine_ops);

CREATE TABLE IF NOT EXISTS adr (
  id           uuid PRIMARY KEY,
  number       integer NOT NULL UNIQUE,
  title        text NOT NULL,
  status       text NOT NULL,
  context      text NOT NULL,
  decision     text NOT NULL,
  consequences text NOT NULL,
    alternatives jsonb NOT NULL DEFAULT '[]',
    created_at   timestamptz NOT NULL DEFAULT now()
  );
`,
  },
  {
    id: '0002_governance',
    sql: `
CREATE TABLE IF NOT EXISTS policy_decision (
  id       uuid PRIMARY KEY,
  actor    text NOT NULL,
  action   text NOT NULL,
  resource text NOT NULL,
  result   text NOT NULL CHECK (result IN ('allow','deny','require_approval')),
  reason   text NOT NULL,
  context  jsonb,
  at       timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS policy_decision_action ON policy_decision (action, at);

CREATE TABLE IF NOT EXISTS kill_switch (
  id        uuid PRIMARY KEY,
  scope     text NOT NULL CHECK (scope IN ('global','product','agent')),
  scope_ref text,
  enabled   boolean NOT NULL DEFAULT false,
  reason    text NOT NULL,
  at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS kill_switch_scope ON kill_switch (scope, scope_ref);
`,
  },
  {
    id: '0003_approval',
    sql: `
CREATE TABLE IF NOT EXISTS approval (
  id             uuid PRIMARY KEY,
  run_id         text NOT NULL,
  stage_id       text NOT NULL,
  gate_key       text NOT NULL,
  operations     jsonb NOT NULL DEFAULT '[]',
  required_roles text[] NOT NULL DEFAULT '{}',
  raised_at      timestamptz NOT NULL,
  decided_at     timestamptz,
  outcome        text CHECK (outcome IN ('approved','denied','edited','escalated')),
  actor          text,
  role           text,
  rationale      text,
  latency_ms     integer
);

CREATE INDEX IF NOT EXISTS approval_run ON approval (run_id, raised_at);
`,
  },
  {
    id: '0004_evaluation',
    sql: `
CREATE TABLE IF NOT EXISTS prompt_version (
  id         text PRIMARY KEY,
  hash       text NOT NULL,
  template   text NOT NULL,
  model_tier text NOT NULL CHECK (model_tier IN ('L','M','S')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS eval_run (
  id            uuid PRIMARY KEY,
  agent         text NOT NULL,
  case_id       text NOT NULL,
  agent_version text NOT NULL,
  passed        boolean NOT NULL,
  judge_score   numeric,
  rubric_ref    text,
  at            timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS eval_run_agent ON eval_run (agent, at);
`,
  },
  {
    id: '0005_research',
    sql: `
CREATE TABLE IF NOT EXISTS source (
  id          text PRIMARY KEY,
  category    text NOT NULL,
  url         text NOT NULL,
  reliability numeric NOT NULL
);

CREATE TABLE IF NOT EXISTS raw_doc (
  id           uuid PRIMARY KEY,
  source_id    text REFERENCES source(id),
  url          text NOT NULL,
  content_hash text NOT NULL UNIQUE,
  content      text NOT NULL,
  fetched_at   timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS problem (
  id            text PRIMARY KEY,
  summary       text NOT NULL,
  frequency     integer NOT NULL,
  severity      numeric NOT NULL,
  embedding     jsonb NOT NULL DEFAULT '[]',
  evidence_refs text[] NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS signal (
  id             uuid PRIMARY KEY,
  problem_id     text NOT NULL REFERENCES problem(id),
  axes           jsonb NOT NULL,
  score          numeric NOT NULL,
  rubric_version text NOT NULL
);

CREATE TABLE IF NOT EXISTS opportunity (
  id            text PRIMARY KEY,
  title         text NOT NULL,
  problem_ids   text[] NOT NULL DEFAULT '{}',
  score         numeric NOT NULL,
  evidence_refs text[] NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS opportunity_score ON opportunity (score DESC);

CREATE TABLE IF NOT EXISTS evidence_bundle (
  id             uuid PRIMARY KEY,
  opportunity_id text NOT NULL REFERENCES opportunity(id),
  claims         jsonb NOT NULL
);
`,
  },
  {
    id: '0006_concepts',
    sql: `
CREATE TABLE IF NOT EXISTS concept (
  id             text PRIMARY KEY,
  opportunity_id text NOT NULL,
  title          text NOT NULL,
  value_prop     text NOT NULL,
  why_now        text NOT NULL,
  user_role      text NOT NULL,
  problem_ids    text[] NOT NULL DEFAULT '{}',
  tam_usd        numeric NOT NULL,
  status         text NOT NULL
);

CREATE TABLE IF NOT EXISTS concept_score (
  id              uuid PRIMARY KEY,
  concept_id      text NOT NULL REFERENCES concept(id),
  axes            jsonb NOT NULL,
  total           numeric NOT NULL,
  weights_version text NOT NULL
);

CREATE INDEX IF NOT EXISTS concept_score_total ON concept_score (total DESC);

CREATE TABLE IF NOT EXISTS dissent (
  id                    uuid PRIMARY KEY,
  concept_id            text NOT NULL REFERENCES concept(id),
  critic                text NOT NULL,
  failure_modes         jsonb NOT NULL,
  kill_criteria         jsonb NOT NULL,
  disconfirming_evidence jsonb NOT NULL,
  unresolved            boolean NOT NULL DEFAULT true
);
`,
  },
  {
    id: '0007_spec',
    sql: `
CREATE TABLE IF NOT EXISTS persona (
  id          text PRIMARY KEY,
  product_id  text NOT NULL,
  role        text NOT NULL,
  goals       jsonb NOT NULL,
  constraints jsonb NOT NULL,
  triggers    jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS job (
  id             text PRIMARY KEY,
  persona_id     text NOT NULL REFERENCES persona(id),
  when_context   text NOT NULL,
  i_want         text NOT NULL,
  so_i_can       text NOT NULL,
  success_metric text NOT NULL
);

CREATE TABLE IF NOT EXISTS journey (
  id         text PRIMARY KEY,
  persona_id text NOT NULL,
  name       text NOT NULL,
  steps      jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS requirement (
  id                  text PRIMARY KEY,
  product_id          text NOT NULL,
  kind                text NOT NULL,
  statement           text NOT NULL,
  priority            text NOT NULL,
  acceptance_criteria jsonb NOT NULL,
  status              text NOT NULL DEFAULT 'proposed'
);

CREATE TABLE IF NOT EXISTS metric (
  id         text PRIMARY KEY,
  product_id text NOT NULL,
  name       text NOT NULL,
  target     numeric NOT NULL,
  source     text NOT NULL
);

CREATE TABLE IF NOT EXISTS pricing_plan (
  id         text PRIMARY KEY,
  product_id text NOT NULL,
  tiers      jsonb NOT NULL
);
`,
  },
  {
    id: '0008_phases_4_8',
    sql: `
-- Phase 4: architecture
CREATE TABLE IF NOT EXISTS arch_component (
  id              text PRIMARY KEY,
  product_id      text NOT NULL,
  name            text NOT NULL,
  responsibility  text NOT NULL,
  requirement_ids text[] NOT NULL DEFAULT '{}',
  depends_on      text[] NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS arch_api (
  id           text PRIMARY KEY,
  component_id text NOT NULL,
  method       text NOT NULL,
  path         text NOT NULL,
  authz        text NOT NULL
);
CREATE TABLE IF NOT EXISTS arch_data_table (
  id         text PRIMARY KEY,
  product_id text NOT NULL,
  name       text NOT NULL,
  columns    jsonb NOT NULL DEFAULT '[]'
);

-- Phase 5: implementation
CREATE TABLE IF NOT EXISTS impl_build_item (
  id             text PRIMARY KEY,
  product_id     text NOT NULL,
  area           text NOT NULL,
  description    text NOT NULL,
  contract_tests jsonb NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS impl_migration (
  id         text PRIMARY KEY,
  product_id text NOT NULL,
  version    integer NOT NULL,
  up_sql     text NOT NULL,
  down_sql   text NOT NULL
);

-- Phase 6: verification
CREATE TABLE IF NOT EXISTS ver_test_case (
  id             text PRIMARY KEY,
  product_id     text NOT NULL,
  kind           text NOT NULL,
  requirement_id text NOT NULL,
  name           text NOT NULL
);
CREATE TABLE IF NOT EXISTS ver_defect (
  id         text PRIMARY KEY,
  product_id text NOT NULL,
  severity   text NOT NULL,
  root_cause text NOT NULL,
  status     text NOT NULL
);
CREATE TABLE IF NOT EXISTS ver_review (
  id              text PRIMARY KEY,
  product_id      text NOT NULL,
  kind            text NOT NULL,
  verdict         text NOT NULL,
  blocking_issues jsonb NOT NULL DEFAULT '[]'
);

-- Phase 7: operations
CREATE TABLE IF NOT EXISTS ops_release (
  id         text PRIMARY KEY,
  product_id text NOT NULL,
  strategy   text NOT NULL,
  rollback   text NOT NULL,
  steps      jsonb NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS ops_health_check (
  id         text PRIMARY KEY,
  product_id text NOT NULL,
  kind       text NOT NULL,
  endpoint   text NOT NULL
);
CREATE TABLE IF NOT EXISTS ops_runbook (
  id         text PRIMARY KEY,
  product_id text NOT NULL,
  trigger    text NOT NULL,
  steps      jsonb NOT NULL DEFAULT '[]'
);

-- Phase 8: growth
CREATE TABLE IF NOT EXISTS growth_experiment (
  id              text PRIMARY KEY,
  product_id      text NOT NULL,
  hypothesis      text NOT NULL,
  variant_a       text NOT NULL,
  variant_b       text NOT NULL,
  metric_id       text NOT NULL,
  holdout_percent numeric NOT NULL
);
CREATE TABLE IF NOT EXISTS growth_trace_link (
  id         uuid PRIMARY KEY,
  product_id text NOT NULL,
  from_type  text NOT NULL,
  from_id    text NOT NULL,
  to_type    text NOT NULL,
  to_id      text NOT NULL,
  relation   text NOT NULL
);
CREATE TABLE IF NOT EXISTS growth_portfolio (
  id         text PRIMARY KEY,
  product_id text NOT NULL,
  action     text NOT NULL,
  rationale  text NOT NULL
);

CREATE INDEX IF NOT EXISTS growth_trace_link_product ON growth_trace_link (product_id, from_id);
`,
  },
  {
    id: '0009_memory_lifecycle',
    sql: `
-- Part B: layered memory lifecycle (docs/MEMORY.md). Additive; the flat "memory" table stays
-- as the episodic projection.
CREATE TABLE IF NOT EXISTS knowledge_item (
  id               uuid PRIMARY KEY,
  -- The layer/status/scope unions are enforced at the schema, not only trusted from application
  -- casts: these columns are plain text, so an out-of-union value would otherwise persist and later
  -- be cast unsoundly on read.
  layer            text NOT NULL CHECK (layer IN ('working','project','global','external')),
  status           text NOT NULL CHECK (status IN ('evidence','project_candidate','project_knowledge','global_candidate','global_knowledge','superseded','deprecated')),
  statement        text NOT NULL,
  topic            text NOT NULL,
  scope            text NOT NULL CHECK (scope IN ('task','project','stack','environment','workload','reusable','hypothetical','deprecated')),
  confidence       numeric NOT NULL,
  project_id       text,
  provenance       jsonb NOT NULL,
  tags             text[] NOT NULL DEFAULT '{}',
  retrieval_score  numeric NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL,
  last_verified_at timestamptz,
  superseded_by    text,
  deprecated       boolean NOT NULL DEFAULT false,
  stale            boolean NOT NULL DEFAULT false,
  content_hash     text NOT NULL,
  failure          jsonb,
  decision         jsonb
);

CREATE INDEX IF NOT EXISTS knowledge_item_layer ON knowledge_item (layer, status);
CREATE INDEX IF NOT EXISTS knowledge_item_topic ON knowledge_item (topic);

CREATE TABLE IF NOT EXISTS knowledge_evidence (
  id          uuid PRIMARY KEY,
  item_id     uuid NOT NULL REFERENCES knowledge_item(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  summary     text NOT NULL,
  provenance  jsonb,
  trust_label text NOT NULL,
  observed_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS knowledge_evidence_item ON knowledge_evidence (item_id);

CREATE TABLE IF NOT EXISTS knowledge_contradiction (
  id         uuid PRIMARY KEY,
  a          text NOT NULL,
  b          text NOT NULL,
  resolution text NOT NULL,
  conditions jsonb NOT NULL,
  rationale  text NOT NULL,
  at         timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_retrieval_log (
  id        uuid PRIMARY KEY,
  task_hash text NOT NULL,
  item_id   text NOT NULL,
  role      text NOT NULL,
  tier      integer NOT NULL,
  outcome   text NOT NULL,
  at        timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS knowledge_retrieval_log_task ON knowledge_retrieval_log (task_hash, at);
`,
  },
  {
    id: '0010_retention',
    sql: `
-- Retention for OPERATIONAL telemetry only. The hash-chained event_log is the audit trail
-- (evidence-or-it-didn't-happen) and is never pruned.
CREATE INDEX IF NOT EXISTS knowledge_retrieval_log_at ON knowledge_retrieval_log (at);
`,
  },
  {
    id: '0011_stage_effect_ledger',
    sql: `
-- R6/R7: one row per (run, stage, effect) that has been applied, so a redelivered job cannot apply
-- it twice. Claim-based: the row is inserted before the effect runs, and applied_at records that it
-- finished. A claim with a null applied_at is a stalled attempt — not a licence to re-apply.
CREATE TABLE IF NOT EXISTS stage_effect (
  run_id     text NOT NULL,
  stage_key  text NOT NULL,
  effect_key text NOT NULL,
  detail     text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  PRIMARY KEY (run_id, stage_key, effect_key)
);

-- Stalled claims are the ones worth looking at: claimed, never completed.
CREATE INDEX IF NOT EXISTS stage_effect_stalled ON stage_effect (claimed_at) WHERE applied_at IS NULL;
`,
  },
  {
    id: '0012_run_state',
    sql: `
-- The durable record of a run's intent and progress.
--
-- Before this table a run existed only as event_log rows plus BullMQ job state, so a job lost
-- between the producer and the worker left no trace anywhere, and a run whose worker died could not
-- be told apart from one that never started (audit R55, R56, F2).
--
-- 'pending' is written by the producer *before* the job is enqueued: that ordering is what makes a
-- lost job detectable rather than invisible. The worker still needs nothing from this row to execute
-- (the request travels in the payload, ADR 0010) — the row exists for detection and for truth, not
-- for dispatch, so writing it first reintroduces no write-then-enqueue race.
--
-- 'unresolved' is not a failure: it means the run did not reach a terminal state the system can
-- attest to — an effect whose outcome is unknown, or a delivery that never finished.
CREATE TABLE IF NOT EXISTS run (
  id           text PRIMARY KEY,
  kind         text NOT NULL,
  actor        text NOT NULL,
  product_id   text,
  status       text NOT NULL CHECK (status IN ('pending','running','succeeded','failed','unresolved')),
  attempt      integer,
  reason       text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz
);

-- The reconciler's query: runs that never reached a terminal state.
CREATE INDEX IF NOT EXISTS run_unfinished ON run (requested_at) WHERE status IN ('pending','running');
`,
  },
  {
    id: '0013_deployment',
    sql: `
-- The durable record of a deployment: what was released, where, and what the environment actually
-- ended up running.
--
-- A deployment is not a run. A run's verdict answers "did the work finish"; this answers "what is in
-- the environment now" — which is why it has its own states (rollback_pending, rolled_back) and its own
-- identity. The two are correlated through run_id rather than merged, because one authority per
-- question is the lesson of R60.
--
-- The row is written *before* any provider call, so a deployment lost in flight leaves a trace rather
-- than nothing (R55's rule), and provider_deployment_id is persisted so reconciliation can ask the
-- provider what really happened instead of deploying again (Example 3, Phase 9).
--
-- 'rejected' and 'blocked' are not failures: one is a refusal before any effect (no authority, or
-- preflight failed), the other is waiting on a human. Recording either as 'failed' would assert
-- something about the environment that nobody established.
CREATE TABLE IF NOT EXISTS deployment (
  id                     text PRIMARY KEY,
  run_id                 text,
  project_id             text NOT NULL,
  environment            text NOT NULL CHECK (environment IN ('development','staging','production')),
  service                text NOT NULL,
  release_id             text NOT NULL,
  artifact_id            text NOT NULL,
  digest                 text NOT NULL,
  source                 text NOT NULL,
  -- The Build subsystem's verification result for this release, consumed rather than re-run. Kept so
  -- the audit can cite what the deployment relied on without re-deriving it.
  release_verified       boolean NOT NULL DEFAULT false,
  verification_ref       text,
  strategy               text CHECK (strategy IS NULL OR strategy IN ('canary','blue-green','rolling','flagged')),
  rollback_of            text,
  mechanism              text CHECK (mechanism IS NULL OR mechanism IN ('traffic-switch','redeploy-artifact')),
  state                  text NOT NULL CHECK (state IN ('requested','blocked','rejected','preparing','deploying','verifying','succeeded','failed','rollback_pending','rolled_back','unresolved')),
  reason                 text,
  provider               text NOT NULL,
  provider_deployment_id text,
  findings               jsonb NOT NULL DEFAULT '[]',
  verification           jsonb,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

-- Idempotency: at most one *in-flight* deployment per (project, environment, service, release). This
-- is what stops two deliveries of one request deploying twice; a terminal row does not block a later,
-- deliberate attempt.
CREATE UNIQUE INDEX IF NOT EXISTS deployment_in_flight
  ON deployment (project_id, environment, service, release_id, digest)
  WHERE state IN ('requested','blocked','preparing','deploying','verifying','rollback_pending');

-- The identity lookup, and the project-scoped read path.
CREATE INDEX IF NOT EXISTS deployment_identity
  ON deployment (project_id, environment, service, release_id, digest, created_at DESC);

-- The reconciler's query. 'blocked' is deliberately absent: a deployment waiting on a human is not
-- abandoned, so staleness means nothing for it. 'unresolved' is present because an unknown outcome is
-- a question the provider may now be able to answer.
CREATE INDEX IF NOT EXISTS deployment_unfinished
  ON deployment (created_at)
  WHERE state IN ('requested','preparing','deploying','verifying','rollback_pending','unresolved');
`,
  },
  {
    id: '0014_knowledge_project_scope',
    sql: `
-- R62: project_id was written to knowledge_item but appeared in no WHERE clause, so one product's
-- knowledge was retrievable as another product's context. The read itself is scoped in code
-- (PostgresKnowledgeStore.scopedItems); these indexes make the scoped predicate cheap.
--
-- The flat "memory" table never had the column at all, so its reads could not be scoped either; this
-- adds it. Additive only: existing rows keep a NULL project_id, which no project-scoped read returns.
ALTER TABLE memory ADD COLUMN IF NOT EXISTS project_id text;

CREATE INDEX IF NOT EXISTS knowledge_item_project ON knowledge_item (project_id, layer);
CREATE INDEX IF NOT EXISTS memory_project ON memory (project_id);
`,
  },
  {
    id: '0015_knowledge_item_checks',
    sql: `
-- The layer/status/scope unions are asserted in the schema. 0009 declares them inline for a fresh
-- database, but a table created before that change keeps the old, unconstrained columns, so this
-- migration adds the same CHECKs to an existing table. Guarded by pg_constraint so re-running (or a
-- fresh database that already has them) is a no-op.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'knowledge_item_layer_check') THEN
    ALTER TABLE knowledge_item
      ADD CONSTRAINT knowledge_item_layer_check
      CHECK (layer IN ('working','project','global','external'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'knowledge_item_status_check') THEN
    ALTER TABLE knowledge_item
      ADD CONSTRAINT knowledge_item_status_check
      CHECK (status IN ('evidence','project_candidate','project_knowledge','global_candidate','global_knowledge','superseded','deprecated'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'knowledge_item_scope_check') THEN
    ALTER TABLE knowledge_item
      ADD CONSTRAINT knowledge_item_scope_check
      CHECK (scope IN ('task','project','stack','environment','workload','reusable','hypothetical','deprecated'));
  END IF;
END $$;
`,
  },
  {
    id: '0016_control_plane',
    sql: `
-- The operator's reads (apps/api). A run's timeline is the event_log rows whose payload names it;
-- without this index every timeline read scans the whole chain.
CREATE INDEX IF NOT EXISTS event_log_run ON event_log ((payload->>'runId'), seq);
CREATE INDEX IF NOT EXISTS event_log_type ON event_log (type, seq);

-- The approvals inbox reads only undecided rows.
CREATE INDEX IF NOT EXISTS approval_pending ON approval (raised_at) WHERE decided_at IS NULL;

-- Acknowledging an alert is a fact about the operator, not about the alert, so it lives in its own
-- table: the hash-chained event_log row that raised the alert is never rewritten.
CREATE TABLE IF NOT EXISTS alert_ack (
  alert_seq bigint PRIMARY KEY REFERENCES event_log (seq),
  acked_by  text NOT NULL,
  acked_at  timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    id: '0017_event_log_tip',
    sql: `
-- The chain's tip, written in the same transaction as every append. verify() anchors on it: max(seq)
-- read from event_log itself falls with a deleted tail, so it could never detect one.
CREATE TABLE IF NOT EXISTS event_log_tip (
  id   smallint PRIMARY KEY CHECK (id = 1),
  seq  bigint NOT NULL,
  hash text NOT NULL
);
INSERT INTO event_log_tip (id, seq, hash)
SELECT 1, seq, hash FROM event_log ORDER BY seq DESC LIMIT 1
ON CONFLICT (id) DO NOTHING;
`,
  },
  {
    id: '0018_policy_decision_hash',
    sql: `
-- The policy a decision was made under (PolicyEngine.policyHash). Nullable: a decision recorded before
-- decisions carried it has none, and inventing one would claim rules nobody recorded.
ALTER TABLE policy_decision ADD COLUMN IF NOT EXISTS policy_hash text;
`,
  },
  {
    id: '0019_phase_run_artifacts',
    sql: `
-- B5: phases 1-8 are real state, not templates a caller reads once.
--
-- phase_run keeps the complete per-phase artifact, so fields the normalized tables do not model
-- (workflows, anomalies, test runs, audit findings, backlog) are still durable and queryable as JSON.
-- The normalized rows below remain the relational projection. The primary key includes run_id, so
-- two runs of the same deterministic corpus never overwrite each other's product.
CREATE TABLE IF NOT EXISTS phase_run (
  run_id      text NOT NULL,
  phase       text NOT NULL,
  product_id  text NOT NULL,
  artifact    jsonb NOT NULL,
  gate        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, phase, product_id)
);

CREATE INDEX IF NOT EXISTS phase_run_product ON phase_run (product_id, phase);

-- Phase 6's generated test expectation was dropped by the relational projection. Additive: existing
-- rows keep NULL, which is honest (the column did not exist when they were written).
ALTER TABLE ver_test_case ADD COLUMN IF NOT EXISTS expectation text;
`,
  },
  {
    id: '0020_knowledge_embedding',
    sql: `
-- S5: semantic recall on the production path. A vector is attached to the knowledge item it
-- describes, keyed by the embedding model (so changing models cannot mix vector spaces). The item
-- remains the source of truth; an item with no vector is ranked lexically.
CREATE TABLE IF NOT EXISTS knowledge_embedding (
  item_id uuid NOT NULL REFERENCES knowledge_item(id) ON DELETE CASCADE,
  model   text NOT NULL,
  dims    integer NOT NULL,
  vector  vector(1536) NOT NULL,
  at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, model)
);

CREATE INDEX IF NOT EXISTS knowledge_embedding_hnsw
  ON knowledge_embedding USING hnsw (vector vector_cosine_ops);
`,
  },
  {
    id: '0021_knowledge_embedding_local',
    sql: `
-- S5: local semantic model vectors. The configured model provider has no embeddings route, so a
-- 384-dimension sentence-transformer can run in-process. It is a separate table because pgvector
-- columns have a fixed width; retrieval selects the table by the embedder's dimensions.
CREATE TABLE IF NOT EXISTS knowledge_embedding_local (
  item_id uuid NOT NULL REFERENCES knowledge_item(id) ON DELETE CASCADE,
  model   text NOT NULL,
  dims    integer NOT NULL,
  vector  vector(384) NOT NULL,
  at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, model)
);

CREATE INDEX IF NOT EXISTS knowledge_embedding_local_hnsw
  ON knowledge_embedding_local USING hnsw (vector vector_cosine_ops);
`,
  },
  {
    id: '0022_deployment_endpoint',
    sql: `
-- Where a deployed product is reachable, recorded when the provider actually put it there.
--
-- The console proxies a product at /apps/<projectId>/ by resolving the project's current *succeeded*
-- deployment to this port. Recorded rather than configured, because a generated product is published on
-- an ephemeral loopback port by its own stack: the only honest answer to "which port" is the one the
-- provider observed and wrote down. A NULL port means this deployment's mechanism publishes none (the
-- simulated provider, or a compose file with no published port), and the proxy reports 404 rather than
-- guessing one.
--
-- Loopback only. The endpoint_host column exists so the fact is stated in the record instead of being
-- assumed by every reader; it is written '127.0.0.1' and is refused by the proxy if it is anything else.
ALTER TABLE deployment ADD COLUMN IF NOT EXISTS endpoint_host text;
ALTER TABLE deployment ADD COLUMN IF NOT EXISTS endpoint_port integer
  CHECK (endpoint_port IS NULL OR (endpoint_port > 0 AND endpoint_port < 65536));

-- The proxy's lookup: the newest succeeded deployment of a project.
CREATE INDEX IF NOT EXISTS deployment_serving
  ON deployment (project_id, created_at DESC)
  WHERE state = 'succeeded';
`,
  },
  {
    id: '0023_approval_feedback',
    sql: `
-- What a human said when they changed a plan rather than accepting or killing it.
--
-- feedback  — a 'revise' decision: the instruction the planner re-plans from.
-- plan_text — an 'edit-plan' decision: the plan the human authored, which becomes the plan verbatim.
-- Both are nullable because every other decision has neither, and both are read only on the
-- single-approval read: they can be long, and an approval inbox listing every plan edit would carry
-- them all. The list queries deliberately select neither column.
ALTER TABLE approval ADD COLUMN IF NOT EXISTS feedback text;
ALTER TABLE approval ADD COLUMN IF NOT EXISTS plan_text text;

-- 'edit-plan' is stored as the pre-existing 'edited' outcome, so the governance counters keep reading
-- it, but 'revise' is a stored outcome of its own: the column is text with a CHECK, and without this
-- a revision could not be recorded at all. Widened, never narrowed — every existing value stays legal.
ALTER TABLE approval DROP CONSTRAINT IF EXISTS approval_outcome_check;
ALTER TABLE approval ADD CONSTRAINT approval_outcome_check
  CHECK (outcome IN ('approved','denied','edited','escalated','revise'));
`,
  },
];
