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
| [docs/EVALUATION-BENCHMARK.md](docs/EVALUATION-BENCHMARK.md) | The benchmark harness: task manifests, the dev/test split and its freeze, configurations and ablations, the metrics, the runner and the dev-only training pipeline |
| [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md) | The security pass: each finding, its fix, and the proof, plus the secure-by-default checklist emitted with generated products |
| [docs/SECURITY-MATRIX.md](docs/SECURITY-MATRIX.md) | Threat → entry point → control → **missing control** → adversarial test → closure criterion, with every gap labelled |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | The deployment subsystem: lifecycle, authorization, verification, recovery, rollback, and what is deliberately unimplemented |
| [docs/SYSTEM-RISKS.md](docs/SYSTEM-RISKS.md) | System-level risk register grounded in the book corpus: 62 risks with evidence, severity, and prioritised actions |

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

## At a glance

- **Control plane:** a Postgres run record plus a BullMQ queue (ADR 0002's fallback, ADR 0010) carry
  the master loop
  (Research → Opportunity → Concept → Spec → Architecture → Build → Verify → Deploy →
  Operate → Improve → Portfolio).
- **Knowledge plane:** Postgres + pgvector, append-only event log, ADRs, traceability
  backbone `Requirement → Component → TestCase → Deployment → Metric → Outcome`.
- **Governance:** every side-effecting action is authorized; irreversible/sensitive ones
  require human approval.

## Getting started

Requirements: Node `^22.22.2 || >=24.15.0`, pnpm 12.6.0 (as pinned in `package.json`), and Docker for local services.

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm test
# everything at once:
pnpm verify
```

Local services (optional for Phase 0.1; required for the knowledge plane, Phase 0.3+):

```bash
docker compose up -d      # Postgres (pgvector) + Redis
cp .env.example .env
```

With `DATABASE_URL` set, the Postgres-backed integration tests in `@buildasaas/memory`
(migrations, hash-chained event log, similarity recall) run; they are skipped otherwise.

The running system: with `DATABASE_URL`, `REDIS_URL` and `API_TOKEN` set and the apps built,

```bash
pnpm serve          # the API (producer) and the worker (consumer) together, until Ctrl-C
pnpm serve:smoke    # boot both, run one request end to end with no model call, shut down
```

`pnpm serve:smoke` exits 0 only when the run went through the API, the queue and the worker, succeeded,
and recorded its events (`scripts/serve.mjs`). The worker schedules its maintenance, reconciliation and
remediation sweeps on boot, so run the smoke against a database you can spare, not one holding work.

From the console, one run can carry a product from research to a running release:

1. **Research** (`New run` → research): sources are read where robots.txt allows, evidence is kept only
   when it quotes the page, and problems are ranked. With "Draft a build specification", the top problem
   becomes a brief whose every requirement cites verified evidence, and it waits in Approvals.
2. **Build**: an approved brief starts run `build-<research run>` through the agent path (plan, QA, code
   with revisions, sandboxed tests, independent review), with the repository's stated rules guarding the
   brief. A task can also be submitted directly (`New run` → task).
3. **Release** (`RELEASE_PROJECT_ID`, [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) §7.3): a reviewed build is
   built into an image with no network and queued as `release-<build run>`; the deployment needs its own
   policy, approval and verification.
4. **Maintain**: an alert queues a repair run through the same agent path, and a later sweep settles it.

Each run's page shows its timeline, what it spent by stage and by specialist, the parts of its brief the
rules guard declined, and the research, build and release runs it is linked to.

Workspace layout:

- `apps/` — `orchestrator` (control-loop driver), `worker` (BullMQ worker host), `api` (the
  operator's HTTP control plane: runs, approvals, kill switch, alerts, live event stream — `docs/API.md`),
  `control-ui` (the operator's console over `api`: runs and their timelines with cost and declines, the
  approvals inbox, the kill switch, alerts, and live updates — `pnpm --filter @buildasaas/control-ui dev`,
  proxying `/api`).
- `packages/` — `shared-types`, `contracts` (the zod wire contract shared by `api` and `control-ui`), `workflow`, `model-gateway`, `memory`, `policy`,
  `sandbox`, `observability`, `agent-runtime`, `approvals`, `evaluation`, `runtime`,
  `research`, `concepts`, `spec`, `architecture`, `implementation`, `verification`,
  `operations`, `growth`, `pipeline`, `deployment`.
- `benchmark/` — the measurement harness: the task corpus, the dev/test split with its checksum
  manifest and freeze marker, the configurations and ablations, the metrics, the runner and reporter,
  and the dev-only training pipeline. A workspace project, not a shipped package.

`@buildasaas/pipeline` runs the entire loop (Phases 1→8) end to end, feeding each phase's
artifacts into the next and reporting whether every phase gate passed.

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
bounded debate, red-team). See [docs/AGENTIC-MESH.md](docs/AGENTIC-MESH.md).

The phase pipelines (`research` → `concepts` → `spec` → `architecture` →
`implementation` → `verification` → `operations` → `growth`) encode ROADMAP Phases 1–8 as
deterministic, gate-checked modules, with Postgres persistence for each phase's artifacts
(migrations `0001`–`0008`).

The control plane targets the Postgres + BullMQ fallback from ADR 0002; the workflow
surface is defined in `@buildasaas/workflow` so a Temporal adapter can replace it later.
