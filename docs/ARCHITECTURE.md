# Architecture — Autonomous SaaS Builder

Status: Approved design (docs-only pass; no runtime code in this repository yet)
Audience: engineers implementing the platform

## 1. Purpose

An autonomous system that runs one continuous loop from market research through
concept generation, specification, architecture, implementation, verification,
deployment, operation, and continuous improvement — with humans holding authority
over irreversible, sensitive, and budgeted actions.

The system does not merely generate code. It researches opportunities, ranks them
with evidence, produces product specifications and architectures, generates and
validates complete codebases, deploys them, observes real outcomes, and feeds those
outcomes back as new requirements.

## 2. Design principles

1. **One loop, two planes.** A durable *control plane* drives work; a
   *knowledge plane* (memory + artifacts) records it. Every hop is gated, logged,
   and traceable.
2. **Deny by default.** No agent action with side effects (spend, write, deploy,
   delete, credential use) executes without an explicit policy decision.
3. **Evidence or it did not happen.** Every claim, score, and decision links to
   source artifacts. Every shipped capability links to its requirement, tests,
   deploy, and metric.
4. **Reversible by default.** Risky work runs in snapshotted sandboxes; failed
   validation auto-restores a known-good state.
5. **Humans own the irreversible.** Legal, budget, credential, sensitive-data, and
   destructive operations block for human approval.
6. **Idempotent, resumable work.** Every stage can be retried without duplicating
   effects; workflow state survives process restarts.
7. **Isolation for trust.** Generated code, third-party dependencies, and
   adversarial tests execute in sandboxes, never on the control host.

## 3. Technology decisions

| Area | Decision | Rationale |
|---|---|---|
| Language/runtime | TypeScript on Node.js, pnpm + Turborepo monorepo | One language across orchestrator, agents, tooling, and generated backends |
| Control plane | Temporal (TypeScript SDK) | Durable long-running workflows, native signals for approvals, durable timers for monitoring, retries |
| Fallback orchestrator | Postgres-backed task graph + BullMQ | Lower-ops option; same stage contracts, documented as an alternative |
| Model access | Internal `ModelGateway`: BYOK, multi-provider (Anthropic, OpenAI, Google, local/Ollama), routing, fallback, caching, cost ledger | Provider independence and centralized budget control |
| Memory | Postgres + pgvector + append-only event log + ADR store + object storage | Relational truth plus semantic recall plus decision history |
| Sandboxes | Ephemeral Docker/gVisor (Firecracker optional) | Safe execution of untrusted and risky work |
| Generated products | One git repository per concept; pluggable deploy adapter | Product isolation, swappable deployment target |
| Observability | OpenTelemetry: workflow → stage → agent → tool → LLM, plus KPI pipelines | End-to-end traceability and product/engineering metrics |
| Secrets | Central broker with short-lived leases | Agents never hold raw long-lived credentials |

See `docs/adr/` for the records behind each decision.

## 4. System layers

```
┌─────────────────────────────────────────────────────────────────────┐
│ Human Control Plane  (approvals, overrides, kill switch, audit)      │
└─────────────────────────────────────────────────────────────────────┘
        ▲ signals/approvals                    │ decisions
┌───────┴──────────────────────────────────────┴──────────────────────┐
│ CONTROL PLANE — Temporal workflows (the master loop)                 │
│  Research → Opportunity → Concept → Spec → Architecture → Build →    │
│  Verify → Deploy → Operate → Improve → Portfolio                     │
└───────┬──────────────────────────────────────────────────────────────┘
        │ stage invocations
┌───────▼───────────────┐   ┌──────────────────┐   ┌────────────────┐
│ AGENT RUNTIME          │   │ MODEL GATEWAY    │   │ POLICY ENGINE  │
│ role agents + critics  │──▶│ providers,routing│◀──│ authz,budgets  │
│ shared tool registry   │   │ cache, ledger    │   │ secrets,guards │
└───────┬───────────────┘   └──────────────────┘   └────────────────┘
        │ reads/writes                                    │ audit
┌───────▼─────────────────────────────────────────────────▼──────────┐
│ KNOWLEDGE PLANE — Postgres, pgvector, event log, ADRs, artifacts    │
└───────┬─────────────────────────────────────────────────────────────┘
        │ artifacts
┌───────▼─────────────────────────────────────────────────────────────┐
│ EXECUTION — Sandboxes (build, test, scan, benchmark, experiments)   │
│             Generated-product pipeline (repo → CI → release)        │
└─────────────────────────────────────────────────────────────────────┘
        │ telemetry
┌───────▼─────────────────────────────────────────────────────────────┐
│ OBSERVABILITY — traces, metrics, logs, alerts, runbooks             │
└─────────────────────────────────────────────────────────────────────┘
```

### 4.1 Control plane

Temporal workflows encode the master loop. Each phase is a workflow; each stage is
an activity or child workflow. Long waits (human approval, monitoring windows) use
signals and durable timers so state survives restarts.

Key workflows:

- `ResearchWorkflow` — Phase 1.
- `ConceptWorkflow` — Phase 2.
- `SpecWorkflow` — Phase 3.
- `ArchitectureWorkflow` — Phase 4.
- `BuildWorkflow` — Phase 5.
- `VerifyWorkflow` — Phase 6.
- `ReleaseWorkflow` — Phase 7.
- `OperateWorkflow` — Phase 7 (long-running).
- `ImproveWorkflow` — Phase 8 (scheduled + event-driven).
- `PortfolioWorkflow` — Phase 8 (scheduled).
- `MasterWorkflow` — sequences the above per product and per run.

### 4.2 Agent runtime

Role agents execute stages. Each agent is defined by a capability contract: allowed
tools, model tier, input/output schema, and policy scope. A shared **tool registry**
exposes governed capabilities (web search, browser automation, sandbox exec, git,
deploy, database, notifications). **Critic / red-team agents** independently review
producer output before acceptance. See `docs/AGENTS.md`.

### 4.3 ModelGateway

Provider-agnostic access with routing, fallback, caching, and cost accounting.
Model tiers (`L` reasoning, `M` mid, `S` small) are resolved to concrete models per
provider. Every call is budget-checked before dispatch and recorded after.

### 4.4 Knowledge plane

Postgres holds normalized truth. pgvector provides semantic recall over artifacts and
decisions. The event log is append-only and hash-chained. ADRs record why significant
decisions were made. Object storage holds large artifacts (repos, reports, traces).
See `docs/DATA-MODEL.md`.

### 4.5 Execution

Sandboxes run builds, tests, benchmarks, scans, and experiments under resource and
egress limits, with snapshot/restore. The generated-product pipeline turns an
architecture into a repository, runs CI, and produces a release candidate.

### 4.6 Policy & Governance

Every side-effecting action passes `authorize(actor, action, resource, context)` and
returns allow / deny / require-approval. Budgets, secrets, irreversible-operation
guards, kill switches, snapshots, and audit live here. See
`docs/POLICY-AND-GOVERNANCE.md`.

### 4.7 Observability

One trace tree per run: workflow → stage → agent → tool → model call. Engineering
KPIs (build/deploy failures, incidents, latency) and product KPIs (activation,
retention, conversion, churn, revenue, support, unit economics) feed dashboards,
alerts, and the improvement loop.

## 5. The core loop

```
Research ─▶ Opportunity ─▶ Concept ─▶ Spec ─▶ Architecture ─▶ Build
   ▲                                                          │
   │                                                          ▼
Portfolio ◀─ Improve ◀─ Operate ◀─ Deploy ◀─────────────── Verify
```

Each arrow is a gated handoff: the producing stage emits artifacts, a critic reviews
them, policy may require human approval, and the result is recorded with traceability
links before the next stage starts.

## 6. Traceability model

The backbone link chain is:

```
Requirement → Component → TestCase → Deployment → Metric → Outcome
```

Every node is a first-class entity. Queries answer "why does this code exist?", "what
proves it works?", "what did it change in production?", and "did it help?".

## 7. Failure handling

- **Stage failure:** retried with backoff; after budget, escalated to a human gate.
- **Validation failure:** competing fixes are proposed, evaluated, and the best is
  applied; unsafe changes are reverted and the prior implementation restored.
- **Production incident:** correlated with recent changes, auto-mitigated within
  policy (scale/restart/rollback/disable), and converted into backlog items.
- **Policy denial:** recorded; the workflow either requests approval or adapts.

## 8. Scaling strategy

- Workflow/activity concurrency bounded per provider and per budget.
- Sandbox pool with warm images; per-task resource ceilings.
- ModelGateway caching and tier routing to control cost and latency.
- Postgres partitioning for event log and metrics; read replicas for analytics.
- Multi-product isolation via separate repos, namespaces, and budgets.

## 9. Out of scope (this pass)

No runtime implementation is produced now. This repository currently contains design
documentation only; implementation phases are tracked in `docs/ROADMAP.md`.
