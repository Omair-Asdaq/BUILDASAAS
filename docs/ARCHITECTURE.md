# Architecture — Autonomous SaaS Builder

Status: Design of record. The implementation now exists in this repository (20 packages under
`packages/`, 3 apps under `apps/`) and is the source of truth where the two disagree.
Audience: engineers implementing the platform

> **Implementation status (2026-10-03).** Where this document names **Temporal** as the control plane,
> what runs is **BullMQ over Redis** — the fallback ADR 0002 itself documents, which ADR 0009 builds
> on. Temporal remains the recorded intent. The implemented run path (producer → queue → worker, the
> request carried in the payload, the effect ledger, the failure breaker, the alert sink) is described
> in `docs/adr/0010-run-dispatch.md`, `docs/SYSTEM-RISKS.md` and `docs/VERIFYING.md`.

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

Workflows that run indefinitely (`OperateWorkflow`, `ImproveWorkflow`) must not
accumulate unbounded event history: they use **Continue-As-New** at a bounded
cadence, triggered by the SDK's history-size suggestion rather than a fixed count,
passing minimal state across executions. LLM and tool I/O lives only in activities
so that workflow replay is deterministic.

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
provider. Calls are checked against configured in-process budgets. Unknown usage is warned about;
the default in-memory ledger records it separately from priced usage, and reservations can remain held.

The configured cost cap is **per route** (`provider|model`), so two models behind one provider keep
separate headrooms. Reservations are estimates, not a guarantee of the provider's eventual bill. A
`429` or a `5xx` is retried a bounded number of times; a failure with reported usage is priced, while
an invoked attempt with unknown usage keeps its reservation in memory. Custom ledgers may omit the
unknown-attempt hook. Those holds do not survive a process restart, and benchmark totals do not yet
include their uncertainty. A malformed body is a
failed step, never a retry. Reasoning tokens count as output tokens. Each role of
the agent path gets its own gateway pointed at its own model, sharing configured route caps
(`docs/adr/0014-real-provider-gateway.md`).

### 4.4 Knowledge plane

Postgres holds normalized truth. pgvector provides semantic recall over artifacts and
decisions. The event log is append-only and hash-chained. ADRs record why significant
decisions were made. Object storage holds large artifacts (repos, reports, traces).
See `docs/DATA-MODEL.md`.

Two clarifications the design depends on: the event log is the **write source of truth**
and the normalized tables are query projections (CQRS), with the hash chain serialized so
a single canonical chain is produced under concurrency. Artifacts carry a **provenance /
trust label** in addition to their lineage, and every model interaction references a
versioned prompt and concrete model, so both the reasoning and its inputs are
reproducible.

### 4.5 Execution

Sandboxes run builds, tests, benchmarks, scans, and experiments under resource and
egress limits, with snapshot/restore. The generated-product pipeline turns an
architecture into a repository, runs CI, and produces a release candidate.

The **builder platform** and the **generated-product runtime** are distinct systems with
distinct infrastructure, credentials, and data. Generated products start from a hardened
golden-path template (secure-by-default auth, billing, tenancy, observability) rather than
regenerating those concerns per product, which recovers shared-code leverage while keeping
the per-product repo/secret/budget isolation of ADR 0006.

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

### 4.8 Trust boundaries & prompt-injection defense

Agents process untrusted external content while holding tools that can change state and
reach credentials — the profile that makes indirect prompt injection a first-class risk,
not a prompting detail. Defense is architectural: a **trust-plane split** (untrusted-input
agents hold read-only tools; privileged agents never receive raw external content), the
**Rule of Two** (at most two of untrusted input / sensitive access / external state change
per context), **quarantined context** for content ingestion, **provenance/trust labels**
that propagate across handoffs and gate tool calls, and **egress allowlisting** for all
agent traffic. See `docs/ARCHITECTURE-IMPROVEMENTS.md` §2 and the trust-boundary diagram
(§8 of `docs/ARCHITECTURE-DIAGRAMS.md`).

### 4.9 Agent evaluation & prompt versioning

The system's own agents are evaluated, not only the products they ship. Prompts and models
are versioned artifacts referenced by every invocation; a two-tier harness runs cheap
deterministic checks on 100% of runs and a calibrated LLM-as-judge on a 5–10% sample, with
agreement measured by Cohen's kappa against a human-labelled set and re-checked for drift.
Critics run on a different model family than producers to avoid correlated blind spots.
See `docs/ARCHITECTURE-IMPROVEMENTS.md` §3.

Implemented today (2026-10-09): `packages/evaluation` carries the two-tier harness, prompt
versioning and the calibration helpers; the repository-root `benchmark/` tree carries the task
corpus, the dev/test split with its checksum manifest and freeze marker, configurations A/B/C and
their ablations, the metrics, a runner and reporter, and a dev-only training pipeline. The split is
held out: a test-split run is refused without a freeze and the owner's confirmation, and the test
split has never been run. See `docs/EVALUATION-BENCHMARK.md`.

### 4.10 Cost governance

Budgets are a strategy, not only a cap. A cost governor enforces two-phase budget control
(reserve before, reconcile after) with a circuit breaker on tokens/steps/errors, tracks
cost-per-viable-concept as a KPI, allocates budget by phase with cheap-early-kill, scales
review depth to blast radius, and prefers self-consistency over multi-agent debate except
where the cost of being wrong justifies it. See `docs/ARCHITECTURE-IMPROVEMENTS.md` §4.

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

The design documents describe the whole system; the implementation now exists for the layers named in
§4–§7, and each section says what is implemented and what is still design. A layer that is not listed
there is still design, and implementation phases are tracked in `docs/ROADMAP.md`.

## 10. The agent path (Phase 3)

`packages/runtime/src/agent-path.ts` implements the build path — plan → code → test → review — as four
stage handlers on the existing execution seam, with the executor deliberately unchanged. The bounded
revision loop lives inside the `code` stage because each stage is invoked once. Every model
completion, workspace write and sandbox command is authorised by the policy engine before it happens;
a skipped acceptance case is not a pass; the reviewer must come from a different declared `family`;
and an exhausted loop hands off through the approval gate as `unresolved` rather than `failed`.
The revision bound is read and validated at boot (`AGENT_PATH_MAX_REVISIONS`). `apps/worker/src/agent-path.ts`
wires the four stages into the worker's handler registry, composing a path per run so a run's plan,
baseline and evidence stay together; the worker registers them only when `AGENT_PATH_ROOT` is
configured. See `docs/adr/0012-agent-path.md` for the decision, the rejected alternatives and exactly
what is not yet wired.
