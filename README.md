# BUILDASAAS — an orchestrated agentic engineering system

An autonomous, end-to-end SaaS builder. An agent loop researches a market, identifies an
opportunity, ranks concepts, writes the specification and architecture, generates and verifies a
codebase, deploys it, operates it, and improves it — while **humans hold authority over every
irreversible, sensitive or budgeted action** through a deny-by-default policy engine and an approval
inbox.

It is measured, not asserted. A 99-task held-out corpus scores each configuration against hidden
acceptance tests, and the full result set ships with the repository.

| Arm | Runs | Task success | Cost | Cost / success |
|---|---:|---:|---:|---:|
| **C-revised (config D)** — adaptive orchestration | 297 | **58.92%** | $3.9466 | **$0.02255** |
| B | 297 | 58.59% | — | $0.02672 |
| A | 297 | 57.58% | — | $0.02732 |
| F (extra, not a proposal arm) | 297 | 58.25% | $4.0918 | $0.02365 |
| ablation: no memory | 297 | 58.25% | $3.9566 | $0.02287 |
| ablation: no governance gate | 297 | 57.91% | $4.2878 | $0.02493 |
| ablation: no research | 297 | 57.24% | $4.0732 | $0.02396 |
| ablation: no independent reviewer | 297 | 0% — 281 null | — | — |

The deeper metrics are measured too — injected-fault detection, research quality, memory usefulness and
per-set success — in [`DERIVED-METRICS.md`](docs/evidence/semester-2026-11-25/DERIVED-METRICS.md),
derived from the committed records without re-running anything. They do not all flatter the system:
on injected-fault tasks the full loop is the **worst** arm (72.2% accepted) and the single agent the
best (83.3%), and 90% of research runs refuse because their citation does not verify. The honest
reading, stated in
[`FINAL/00_READ_FIRST/STATUS.md`](FINAL/00_READ_FIRST/STATUS.md): the full loop does **not** show a
large correctness gain over the baselines, and the pre-registered held-out hard-set criterion is
**NOT MET**. What it does show is a small cost advantage per success ($0.02255 vs $0.02732 for A); a
paired C-vs-F test is not distinguishable (+0.7 pp, 95% CI [−3.0, +4.4]). The governance boundary is
**not yet demonstrated** — every policy-set run ended `failed`, so the gate was never exercised, and
the earlier "zero policy violations" figure was a literal rather than a measurement.

### Quickstart

```bash
pnpm install
pnpm verify          # build + typecheck + lint + offline tests + docs gate
pnpm start           # Postgres + Redis + API + worker; the API serves the console too
```

`pnpm start` prints one URL — `http://127.0.0.1:8787/` — that opens the console, and the API token to
sign in with. There is nothing else to start: the console is a static build the API serves same-origin.

Requires Node >= 22 and pnpm >= 9, and Docker for the local services. No model key is needed for the
deterministic phase pipeline; a live run needs a provider key, a stated budget and an explicit
`--confirm-live`.

Read the evidence in [`FINAL/`](FINAL/00_READ_FIRST/README.md) — the reproduction commands, the
per-arm results, the gate logs, the technical report and the traceability matrix — or the design of
record in [`docs/`](docs/ARCHITECTURE.md).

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
| [docs/SEMESTER-REPORT-2026-12-02.md](docs/SEMESTER-REPORT-2026-12-02.md) | The semester plan answered requirement by requirement: what was built, how each is proven, and what is honestly not proven |
| [docs/DELIVERABLE-2026-12-02.md](docs/DELIVERABLE-2026-12-02.md) | The distributable zip: what it contains, its SHA-256, and the gate run from the extracted copy |
| [docs/C-REVISED-PROTOCOL.md](docs/C-REVISED-PROTOCOL.md) | The prospective pre-registration of protocol `semester-2026-v2`: adaptive D is **C (revised)**, historical C/D labels retained, historical artifact hashes pinned untouched |
| [docs/SEMESTER-ALIGNMENT-REPORT.md](docs/SEMESTER-ALIGNMENT-REPORT.md) | Acceptance evidence report: every goal criterion tied to a command, its observed result, and the code/document that owns it |
| [docs/CONFIG-E-FINAL-AUDIT.md](docs/CONFIG-E-FINAL-AUDIT.md) | Configuration E: a single coding agent with a mandatory, runtime-gated final audit on every completion path |
| [docs/CONFIG-G-ADAPTIVE-FINAL-AUDIT.md](docs/CONFIG-G-ADAPTIVE-FINAL-AUDIT.md) | Configuration G: configuration D's adaptive orchestration plus the mandatory final audit on every completed path |
| [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md) | The security pass: each finding, its fix, and the proof, plus the secure-by-default checklist emitted with generated products |
| [docs/SECURITY-MATRIX.md](docs/SECURITY-MATRIX.md) | Threat → entry point → control → **missing control** → adversarial test → closure criterion, with every gap labelled |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | The deployment subsystem: lifecycle, authorization, verification, recovery, rollback, and what is deliberately unimplemented |
| [docs/SYSTEM-RISKS.md](docs/SYSTEM-RISKS.md) | System-level risk register grounded in the book corpus: 62 risks with evidence, severity, and prioritised actions |
| [docs/evidence/functional-2026-12-04/RUN.md](docs/evidence/functional-2026-12-04/RUN.md) | One live agent-path run end to end: run id, every event, model spend, the approval and its decision, the workspace tree, and the first attempt that failed and why |
| [docs/evidence/functional-2026-12-05/DEPLOY.md](docs/evidence/functional-2026-12-05/DEPLOY.md) | One live console deploy end to end: the run it shipped, the deployment id, the policy refusal and the environment refusal that were both exercised, the approval that turned `blocked` into `succeeded`, and the product served through `/apps/<projectId>/` |
| [docs/evidence/functional-2026-12-05/PLAN-REVISIONS.md](docs/evidence/functional-2026-12-05/PLAN-REVISIONS.md) | Three live runs proving the plan gate's four outcomes: a `revise` that cost a second planner call and was honoured, an `edit-plan` that cost none and whose text the coder built from, and a denial that still ends `clarification-declined` |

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
- **Declared placeholders:** `packages/concepts/src/axes.ts` (13-axis scores from TAM and string length)
  and `packages/agent-runtime/src/orchestrator.ts`'s `splitPlan` (a deterministic plan splitter, not a
  model planner) are labelled stand-ins in code, not model-backed implementations.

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
# the whole app — API, worker, Postgres/Redis and the console — on one port:
pnpm start
```

`pnpm start` is the one command: it starts Postgres and Redis, builds the console if it is missing,
then starts the API and the worker. The API serves the built console under `apps/control-ui/dist` on
its own port, so `http://127.0.0.1:8787/` is the app and `/api/health` is its health — one origin, no
CORS, no second server. With no subsystem configured the worker runs the deterministic phase pipeline
(`PHASE_PATH=1`), so no model key is required; set `AGENT_PATH_ROOT`, `AGENT_MESH=1`, `RESEARCH_PATH=1`,
`IMAGE_BUILD_ROOT` or `DEPLOYMENT_PROVIDER` for another path. `pnpm stack --dry-run` prints the plan and
resolved environment, `--down` removes the containers when the stack stops, `--no-ui` serves no console
and `--ui-only` just builds it. A `.env` is read first (see `.env.example`).

## The operator console

`apps/control-ui` is a Vite + React single-page console over `apps/api` (`docs/API.md`). It is the
workspace the mockups describe: **Home · New Build · Projects · Approvals · Knowledge · System Health ·
Settings**, on the dark theme, with the live event stream wired into every screen.

The API serves the built console itself (`apps/api/src/app.ts`), so `pnpm start` is the whole install:

```bash
pnpm start      # then open http://127.0.0.1:8787/ and sign in with the printed token
```

`CONTROL_UI_DIST` points the API at a different build, and `CONTROL_UI=0` serves no console at all; with
no build present the API boots and serves `/api` only. `pnpm --filter @buildasaas/control-ui dev` still
runs Vite with hot reload, proxying `/api` to `API_PROXY_TARGET` (default `http://127.0.0.1:8787`), which
is what to use while changing the console. The bearer token is kept in `localStorage` so a reload does not
sign you out; provider keys never reach the browser.

Local services (required for the API, worker and console):

```bash
docker compose up -d      # Postgres (pgvector) + Redis
cp .env.example .env
```

With `DATABASE_URL` set, the Postgres-backed integration tests in `@buildasaas/memory`
(migrations, hash-chained event log, similarity recall) run; they are skipped otherwise.

Workspace layout:

- `apps/` — `worker` (BullMQ worker host), `api` (the operator's HTTP control plane and the static host
  for the built console: runs, approvals, kill switch, alerts, projects, knowledge, system health,
  settings, live event stream — `docs/API.md`), `control-ui` (the operator's console over `api`, served
  by `api` and also runnable with hot reload via `pnpm --filter @buildasaas/control-ui dev`).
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
