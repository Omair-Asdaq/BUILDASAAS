# Initial inventory — incomplete

At `e7fa6ba`, the monorepo contains 27 workspace packages plus the root, including API, worker, orchestrator, control UI, runtime, workflow, memory, sandbox, policy, model gateway and benchmark. Directory existence is not proof of integration. Operational status of the complete stack: **NOT VERIFIED**.

```mermaid
flowchart LR
  API[HTTP API] --> Producer[startRun]
  Producer --> DB[(Postgres run and pending request)]
  DB --> Dispatcher[worker pending dispatcher]
  Dispatcher --> Queue[(BullMQ / Redis)]
  Queue --> Worker[worker processor]
  Worker --> Runtime[RunExecutor]
  Runtime --> Policy[policy and approvals]
  Runtime --> Handlers[registered stage handlers]
  Runtime --> DB
  Handlers --> Agent[configured agent path]
  Agent --> Model[model gateway]
  Agent --> Sandbox[Docker sandbox]
```

The pending-dispatch path has been exercised with real PostgreSQL and Redis and a fixture handler, including acceptance while Redis was unavailable. Agent handlers are registered only when `AGENT_PATH_ROOT` is configured (`apps/worker/src/agent-path.ts`). Compose defines Postgres/pgvector, Redis with AOF, and an egress proxy. The README's earlier Node version discrepancy was corrected to match root `package.json`. The inventory of individual subsystem callers and security boundaries remains incomplete.
