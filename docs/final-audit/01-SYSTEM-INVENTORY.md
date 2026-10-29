# Initial inventory — incomplete

At `e7fa6ba`, the monorepo contains 27 workspace packages plus the root, including API, worker, orchestrator, control UI, runtime, workflow, memory, sandbox, policy, model gateway and benchmark. Directory existence is not proof of integration. Operational status of the complete stack: **NOT VERIFIED**.

```mermaid
flowchart LR
  API[HTTP API] --> Producer[startRun]
  Producer --> DB[(Postgres run intent)]
  Producer --> Queue[(BullMQ / Redis)]
  Queue --> Worker[worker processor]
  Worker --> Runtime[RunExecutor]
  Runtime --> Policy[policy and approvals]
  Runtime --> Handlers[registered stage handlers]
  Runtime --> DB
  Handlers --> Agent[configured agent path]
  Agent --> Model[model gateway]
  Agent --> Sandbox[Docker sandbox]
```

This diagram represents source-level connections, not an executed integration. Agent handlers are registered only when `AGENT_PATH_ROOT` is configured (`apps/worker/src/agent-path.ts`). Compose defines Postgres/pgvector, Redis with AOF, and an egress proxy. `README.md` advertises Node >=20, whereas the authoritative root `package.json` requires `^22.22.2 || >=24.15.0`. Investigate installation, migrations, security boundaries and each package's callers further.
