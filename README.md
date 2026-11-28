# Project — Autonomous SaaS Builder

Design documentation for an autonomous, end-to-end SaaS builder: a system that
researches markets, identifies opportunities, generates and ranks SaaS concepts,
produces specifications and architectures, generates and validates complete codebases,
deploys and operates them, and continuously improves them — with humans holding
authority over irreversible, sensitive, and budgeted actions.

> The design docs describe the full system. **Phase 0.1 — the buildable monorepo
> skeleton — now exists under `apps/` and `packages/`**; later phases are tracked in
> the roadmap.

## Documentation index

| Document | Contents |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System design: planes, layers, core loop, failure handling, scaling |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Phases 0–8 with every stage defined and milestone exit criteria |
| [docs/AGENTS.md](docs/AGENTS.md) | Agent roster, capability contracts, tool registry, coordination protocol |
| [docs/DATA-MODEL.md](docs/DATA-MODEL.md) | Entities and schemas for execution, knowledge, product, delivery, ops, governance |
| [docs/POLICY-AND-GOVERNANCE.md](docs/POLICY-AND-GOVERNANCE.md) | Deny-by-default policy, budgets, secrets, guards, audit, kill switches |
| [docs/ARCHITECTURE-DIAGRAMS.md](docs/ARCHITECTURE-DIAGRAMS.md) | Mermaid diagrams: layers, loop, gate sequence, data flow, traceability, deploy, policy, trust boundaries, budget breaker |
| [docs/ARCHITECTURE-IMPROVEMENTS.md](docs/ARCHITECTURE-IMPROVEMENTS.md) | Evidence-backed review: prompt-injection defense, agent evals, cost governance, Temporal/CQRS/tenancy, with proposed ADRs |
| [docs/AGENTIC-MESH.md](docs/AGENTIC-MESH.md) | One-orchestrator agentic mesh: role-specialized agents, adversarial verification, handoff protocol, rollout |
| [docs/AGENT-PROFILES.md](docs/AGENT-PROFILES.md) | Per-agent profiles grounded in the book library: rules, refusals, failure modes, metrics, and recorded source contradictions |
| [docs/MEMORY.md](docs/MEMORY.md) | Layered memory: working/project/global/external, promotion rules, provenance, contradictions, staleness, maintenance, retrieval and feedback |
| [docs/CACHING.md](docs/CACHING.md) | Completion, semantic, embedding and retrieval caches: keys, gates, bounds, the replay-boundary rule, and the hit-rate KPI/alert |
| [docs/API.md](docs/API.md) | The control-plane HTTP API (`apps/api`): auth, every route, the live event stream, and what each answer means |
| [docs/VERIFYING.md](docs/VERIFYING.md) | Verification tiers, the bounded service-boot procedure, and `pnpm verify:db` (a skip is not a pass) |
| [docs/REVIEW-RESOLUTION-2026-11-28.md](docs/REVIEW-RESOLUTION-2026-11-28.md) | The DEEP_REVIEW findings against the current tree: fixed items with their tests, and the remaining external work |
| [docs/EVALUATION-BENCHMARK.md](docs/EVALUATION-BENCHMARK.md) | The benchmark harness: task manifests, the dev/test split and its freeze, configurations and ablations, the metrics, the runner and the dev-only training pipeline |
| [docs/SEMESTER-TRACEABILITY.md](docs/SEMESTER-TRACEABILITY.md) | Proposal-to-code traceability for the 11-stage loop: real production caller, files, tests and an honest outcome per stage and requirement |
| [docs/C-REVISED-PROTOCOL.md](docs/C-REVISED-PROTOCOL.md) | The prospective pre-registration of protocol `semester-2026-v2`: adaptive D is **C (revised)**, historical C/D labels retained, historical artifact hashes pinned untouched |
| [docs/SEMESTER-ALIGNMENT-REPORT.md](docs/SEMESTER-ALIGNMENT-REPORT.md) | Acceptance evidence report: every goal criterion tied to a command, its observed result, and the code/document that owns it |
| [docs/CONFIG-E-FINAL-AUDIT.md](docs/CONFIG-E-FINAL-AUDIT.md) | Configuration E: a single coding agent with a mandatory, runtime-gated final audit on every completion path |
| [docs/CONFIG-G-ADAPTIVE-FINAL-AUDIT.md](docs/CONFIG-G-ADAPTIVE-FINAL-AUDIT.md) | Configuration G: configuration D's adaptive orchestration plus the mandatory final audit on every completed path |
| [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md) | The security pass: each finding, its fix, and the proof, plus the secure-by-default checklist emitted with generated products |
| [docs/SECURITY-MATRIX.md](docs/SECURITY-MATRIX.md) | Threat → entry point → control → **missing control** → adversarial test → closure criterion, with every gap labelled |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | The deployment subsystem: lifecycle, authorization, verification, recovery, rollback, and what is deliberately unimplemented |
| [docs/SYSTEM-RISKS.md](docs/SYSTEM-RISKS.md) | System-level risk register grounded in the book corpus: 62 risks with evidence, severity, and prioritised actions |
| [apps/harness-desktop/README.md](apps/harness-desktop/README.md) | BUILDASAAS: the local desktop control plane (projects, runs, approvals, costs, artifacts) plus the Harness Lab |

## Decision records

| ADR | Decision |
|---|---|
| [0001](docs/adr/0001-typescript-monorepo.md) | TypeScript monorepo |
| [0002](docs/adr/0002-temporal-control-plane.md) | Temporal as the durable control plane |
| [0003](docs/adr/0003-byok-multi-provider-model-gateway.md) | BYOK multi-provider ModelGateway |
| [0004](docs/adr/0004-postgres-pgvector-memory.md) | Postgres + pgvector for memory |
| [0005](docs/adr/0005-sandbox-isolation.md) | Sandbox isolation for untrusted execution |
| [0006](docs/adr/0006-per-concept-git-repos.md) | One git repository per generated product |
| [0007](docs/adr/0007-policy-enforced-human-control.md) | Policy-enforced human control |
| [0008](docs/adr/0008-model-backed-verification.md) | Model-backed verification, with deterministic fallbacks |
| [0009](docs/adr/0009-queue-scheduling-api.md) | Queue scheduling belongs to the workflow engine |
| [0010](docs/adr/0010-run-dispatch.md) | A run's request travels in the job payload |
| [0011](docs/adr/0011-retrieval-project-scope.md) | Knowledge retrieval is scoped to a project |
| [0012](docs/adr/0012-agent-path.md) | The real agent path runs as stage handlers, with a bounded revision loop |
| [0013](docs/adr/0013-second-provider-and-family-checked-review.md) | A second provider, family-checked review, and route-scoped caches |
| [0014](docs/adr/0014-real-provider-gateway.md) | Per-route cost, reasoning tokens, bounded retries, and two wired routes |
| [0015](docs/adr/0015-adopted-scope.md) | A build adopts an approved research scope, by digest |
| [0016](docs/adr/0016-adaptive-orchestration.md) | Adaptive orchestration: route each task to the cheapest adequate strategy |

## At a glance

- **Control plane:** a Postgres run record plus a BullMQ queue (ADR 0002's fallback, ADR 0010) carry
  the master loop
  (Research → Opportunity → Concept → Spec → Architecture → Build → Verify → Deploy →
  Operate → Improve → Portfolio).
- **Knowledge plane:** Postgres + pgvector, append-only event log, ADRs, traceability
  backbone `Requirement → Component → TestCase → Deployment → Metric → Outcome`.
- **Governance:** every side-effecting action is authorized; irreversible/sensitive ones
  require human approval.
- **Declared placeholders:** `packages/concepts/src/axes.ts` (13-axis scores from TAM and string length),
  `packages/agent-runtime/src/orchestrator.ts`'s `splitPlan` (a deterministic plan splitter, not a model
  planner) and `apps/orchestrator/src/index.ts`'s `echoWorker` are labelled stand-ins in code, not
  model-backed implementations.

## Getting started

Requirements: Node >= 20, pnpm >= 9, Docker (for local services).

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm test
# everything at once:
pnpm verify
# the local desktop control plane:
pnpm app
# headless API + worker + Postgres/Redis:
pnpm stack
```

`pnpm stack` starts Postgres and Redis, then the API and the worker, and prints the API URL and token.
With no subsystem configured it runs the deterministic phase pipeline (`PHASE_PATH=1`), so no model key
is required; set `AGENT_PATH_ROOT`, `AGENT_MESH=1`, `RESEARCH_PATH=1`, `IMAGE_BUILD_ROOT` or
`DEPLOYMENT_PROVIDER` for another path. `pnpm stack --dry-run` prints the plan and resolved environment;
`--down` removes the containers when the stack stops. A `.env` is read first (see `.env.example`), and the
desktop app remains the single-project option.

## BUILDASAAS desktop control plane

`apps/harness-desktop` is the local Electron app **BUILDASAAS**. It chooses a project folder, starts the
real API/worker and Docker Postgres/Redis, submits task/research/product runs, and records every run's
plan, builds, verification, selected context and model usage. Research runs can find their own sources:
the agent plans queries, uses DuckDuckGo result pages with no key (or an optional Brave/Tavily API),
filters and ranks candidates, and freezes the discovery before fetching. Every included/excluded
source, provider attempt, fetch failure and verified quote is shown in the run's Sources tab. It also
provides approvals, alerts, a kill switch, cost controls, a searchable endpoint/ADR reference and a
tool-driven orchestrator chat with confirmation for mutating tools. The renderer is sandboxed, makes no
network requests and reaches the API only through named main-process operations; the bearer token and
provider keys stay in main.

The original harness work is retained as **Harness Lab** (harness tree, compose, experience library,
benchmark results and the allowlisted CLI console). See
[apps/harness-desktop/README.md](apps/harness-desktop/README.md) for prerequisites, the live-stack
setup, packaging and security model; [UI-REVIEW.md](apps/harness-desktop/UI-REVIEW.md) is the
evidence-backed audit, including the live-path verification gap.

Local services (required for the BUILDASAAS control plane; the Harness Lab works without them):

```bash
docker compose up -d      # Postgres (pgvector) + Redis
cp .env.example .env
```

With `DATABASE_URL` set, the Postgres-backed integration tests in `@buildasaas/memory`
(migrations, hash-chained event log, similarity recall) run; they are skipped otherwise.

Workspace layout:

- `apps/` — `orchestrator` (control-loop driver), `worker` (BullMQ worker host), `api` (the
  operator's HTTP control plane: runs, approvals, kill switch, alerts, live event stream — `docs/API.md`),
  `control-ui` (the operator's console over `api`: runs and their timelines, the approvals inbox, the kill
  switch, alerts, and live updates — `pnpm --filter @buildasaas/control-ui dev`, proxying `/api`).
- `packages/` — `shared-types`, `contracts` (the zod wire contract shared by `api` and `control-ui`), `workflow`, `model-gateway`, `memory`, `policy`,
  `sandbox`, `observability`, `agent-runtime`, `approvals`, `evaluation`, `runtime`,
  `research`, `concepts`, `spec`, `architecture`, `implementation`, `verification`,
  `operations`, `growth`, `pipeline`, `deployment`.
- `benchmark/` — the measurement harness: the task corpus, the dev/test split with its checksum
  manifest and freeze marker, the configurations and ablations, the metrics, the runner and reporter,
  and the dev-only training pipeline. A workspace project, not a shipped package.

`@buildasaas/pipeline` runs the entire loop (Phases 1→8) end to end, feeding each phase's
artifacts into the next. Its result says `templatesWellFormed`, not "verified": phases 3–8 generate
deterministic templates and check those literals, so their checks pass for any concept that survives
phase 2. `verified` is `false` and only an evidence-bearing producer may set it.

`benchmark/` is the measurement harness: task manifests with hidden acceptance tests, a deterministic
dev/test split with a checksum manifest and a freeze marker the harness requires before any test-split
run, configurations A/B/C and their ablations, the metrics, a runner and reporter, three executors
(`synthetic`, `replay:<file>`, and `live` — the agent path, refused unless `LIVE_MODEL=1` and
`--confirm-live`), an authoring lint with a per-set template, and a dev-only training pipeline. It is a
workspace project so `pnpm verify` builds and tests it, but it is not a shipped package. See
[docs/EVALUATION-BENCHMARK.md](docs/EVALUATION-BENCHMARK.md).

`@buildasaas/agent-runtime` implements the **agentic mesh**: one orchestrator that overlooks
everything, role-specialized agents (backend, frontend, database, devops, qa, security, …),
A2A-shaped agent cards, an orchestrator-mediated handoff protocol with task lifecycle and trust
propagation, and an **adversarial layer** (continuous verifier, best-of-N pivot tournament,
bounded debate, red-team). See [docs/AGENTIC-MESH.md](docs/AGENTIC-MESH.md). **It now has a production
caller:** with `AGENT_MESH=1`, `apps/worker` constructs the default roster behind the configured
coder/reviewer routes and gives the orchestrator to `RunExecutor`; a stage that carries `capability`
is dispatched to a specialist and independently reviewed. The plan → code → test → review agent path
in `packages/runtime` remains a separate subsystem.

The phase pipelines (`research` → `concepts` → `spec` → `architecture` →
`implementation` → `verification` → `operations` → `growth`) encode ROADMAP Phases 1–8 as
deterministic templates. With `PHASE_PATH=1`, `apps/worker` registers `phases` (generate and freeze
the full result) and `phases-persist` (write the normalized rows plus a `phase_run` JSON artifact in
one transaction). The normalized projection is partial by design: tables with no queryable shape are
kept in `phase_run` and named in [docs/DATA-MODEL.md](docs/DATA-MODEL.md).

The control plane targets the Postgres + BullMQ fallback from ADR 0002; the workflow
surface is defined in `@buildasaas/workflow` so a Temporal adapter can replace it later.
