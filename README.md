# Project — Autonomous SaaS Builder

Design documentation for an autonomous, end-to-end SaaS builder: a system that
researches markets, identifies opportunities, generates and ranks SaaS concepts,
produces specifications and architectures, generates and validates complete codebases,
deploys and operates them, and continuously improves them — with humans holding
authority over irreversible, sensitive, and budgeted actions.

> This repository currently contains **design documentation only**. No runtime code is
> produced in this pass; implementation phases are tracked in the roadmap.

## Documentation index

| Document | Contents |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System design: planes, layers, core loop, failure handling, scaling |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Phases 0–8 with every stage defined and milestone exit criteria |
| [docs/AGENTS.md](docs/AGENTS.md) | Agent roster, capability contracts, tool registry, coordination protocol |
| [docs/DATA-MODEL.md](docs/DATA-MODEL.md) | Entities and schemas for execution, knowledge, product, delivery, ops, governance |
| [docs/POLICY-AND-GOVERNANCE.md](docs/POLICY-AND-GOVERNANCE.md) | Deny-by-default policy, budgets, secrets, guards, audit, kill switches |
| [docs/ARCHITECTURE-DIAGRAMS.md](docs/ARCHITECTURE-DIAGRAMS.md) | Mermaid diagrams: layers, loop, gate sequence, data flow, traceability, deploy, policy |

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

## At a glance

- **Control plane:** Temporal workflows encode the master loop
  (Research → Opportunity → Concept → Spec → Architecture → Build → Verify → Deploy →
  Operate → Improve → Portfolio).
- **Knowledge plane:** Postgres + pgvector, append-only event log, ADRs, traceability
  backbone `Requirement → Component → TestCase → Deployment → Metric → Outcome`.
- **Governance:** every side-effecting action is authorized; irreversible/sensitive ones
  require human approval.
