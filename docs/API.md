# Control-plane API

`apps/api` is the operator's HTTP surface over the engine: submit runs, read their status and timeline,
decide approvals, flip the kill switch, acknowledge alerts, and follow the event log live. Before it
existed, none of these had a channel: approvals and kill switches were written only by tests, and run
status could be read only from the database.

It is a [Hono](https://hono.dev) app (`apps/api/src/app.ts`, `createApp(deps, config)`) over ports the
API declares (`apps/api/src/ports.ts`), satisfied structurally by the Postgres stores in
`@buildasaas/memory` and by `InMemoryControlPlane` (`apps/api/src/fakes.ts`) in tests. Request and
response shapes are the zod schemas in `@buildasaas/contracts` (`packages/contracts/src/index.ts`),
the same ones the UI parses.

## Running it

```bash
docker compose up -d                       # Postgres + Redis
pnpm --filter @buildasaas/api build
API_TOKEN=<24+ chars> DATABASE_URL=... REDIS_URL=... node apps/api/dist/main.js
```

`loadApiConfig` (`apps/api/src/config.ts`) validates everything before a connection opens. The
variables are documented in `.env.example`. **`API_TOKEN` is required** (≥ 24 characters): an API with
no token would hand the kill switch to anyone who can reach the port, so the boot is refused instead.
The token is never echoed — a refused one is reported by length only. The server binds `127.0.0.1`
unless `API_HOST` says otherwise.

## Authentication and identity

Every route except `GET /api/health` needs `Authorization: Bearer <API_TOKEN>`, compared in constant
time. The stream alone also accepts `?token=`, because `EventSource` cannot set headers; that puts the
token in a URL, which is acceptable only because this API is local and single-operator.

There is one principal, `API_OPERATOR` (default `operator`). The actor is **never** taken from a
request body — `POST /api/runs` refuses a body that names one — so a caller cannot attribute work to
someone else. The operator's roles come from `API_OPERATOR_ROLES` and are checked with
`authorizeDecision` (`packages/approvals/src/gate.ts`), the same rule the in-memory gate uses.

**Where pending approvals come from.** The worker raises them through `DurableApprovalHandoff`
(`apps/worker/src/approval-handoff.ts`): a deployment stage blocked on an approval, or an agent-path
revision loop that ran out of revisions, writes a pending `approval` row naming the exact operation
(`approval.raised` is appended so the console's live stream refreshes), then waits for the decision this
API records. An approved deployment resumes the same blocked record; a denial fails the stage; no decision
within `APPROVAL_TIMEOUT_MS` (default 15 minutes) closes the row as a system denial and leaves the stage
`unresolved` — silence is never consent.

Every mutation is appended to the hash-chained `event_log` as the operator (`approval.decided`,
`kill_switch.set`, `alert.acked`), so the audit trail of a human decision is the same chain that records
the engine. The record is written **in the same transaction** as the mutation (`appendChained` in
`packages/memory/src/event-log.ts`): a decision, a switch change or an ack never stands without its
audit record, and a failed audit append rolls the mutation back.

## Routes

| Route | Answer |
|---|---|
| `GET /api/health` | `200 {ok:true}`, or `503` when the database does not answer. Unauthenticated |
| `POST /api/runs` | `202 {runId}`; records the intent row, then enqueues (`startRun`, ADR 0010). `409` on a repeated `runId`, `400` on a body that does not match `CreateRunBodySchema` |
| `GET /api/runs?status=&limit=&before=` | Newest first. `status` is one persisted state; there is no merged "done" |
| `GET /api/runs/:id` | The run record. **`404` when absent** — never a synthesized `pending` |
| `GET /api/runs/:id/events` | The run's timeline from `event_log` (index `event_log_run`) |
| `GET /api/runs/:id/approvals` | Every approval raised for the run, decided or not |
| `GET /api/approvals` | The pending inbox, oldest first |
| `GET /api/governance/patterns` | Per gate, from the last 1,000 decided approvals: approved / denied / edited counts, median decision latency, and whether the history is one-sided (`always-approved`, `always-denied`, `mixed`, `too-few` under 10 decisions). **Analysis only** — it never changes a gate or decides anything |
| `GET /api/knowledge/regressions?projectId=<id>` | Where one project's recorded failures cluster: per file, the rejected changes that touched it and the checks that failed with them; per check, the files it caught; and, for a file with two or more failures, which checks to run first or that a regression test is missing (every check passed and a reviewer still rejected it). `projectId` is required (400 without it); the shared layers and that project's own are read, as retrieval reads them. **Analysis only**: it never runs a test, changes a check or blocks a change |
| `POST /api/approvals/:id/decision` | `{outcome:'approved', rationale?}` or `{outcome:'denied', rationale}` — a denial must say why. `404` unknown, `403` when the operator lacks a required role, **`409` when already decided** |
| `GET /api/kill-switch` / `PUT /api/kill-switch` | List, or set `{scope, scopeRef, enabled, reason}`. `global` takes no `scopeRef`; `product`/`agent` require one |
| `GET /api/alerts?unacked=true` | `alert.raised` events, newest first, with their acknowledgement |
| `POST /api/alerts/:seq/ack` | `acked` or `already-acked`; `404` for a sequence that is not an alert |
| `GET /api/stream` | Server-sent events (below) |

A decision is atomic: `PostgresApprovalStore.decide` updates only while `decided_at IS NULL`, so of two
concurrent decisions exactly one lands and the other answers `409` (proved against Postgres in
`packages/memory/src/control-plane.integration.test.ts`). `record`, which upserts, is not used for this.

## The live stream

`GET /api/stream` tails `event_log` by sequence. It first sends `event: ready` with the starting
sequence, then one `event: event` per row with `id: <seq>` and the event as JSON. A client resumes with
`Last-Event-ID` (browsers send it automatically) or `?since=<seq>`, so a reconnect neither replays nor
skips. A new client starts at the chain's tip, not at genesis. It polls every `API_STREAM_POLL_MS`.

## Not yet served

A run's **model spend** is durable and read through the timeline: the worker's agent path appends one
`model.usage` event per completed model call (`stage`, `role`, `specialist` — planner, coder, qa or
reviewer, read from the prompt version, so the record is also the run's log of who was invoked — `provider`, `model`, `tokensIn`,
`cachedTokensIn`, `tokensOut`, `reasoningTokens`, `costUsd`, `latencyMs`; a figure the model port did not
report is `null`, never 0), so `GET /api/runs/:id/events` carries it and the console's run page sums it by
stage. Two limits: a call that failed before the provider answered is not in it (the gateway's in-memory
`InMemoryCostLedger` keeps those attempts, process-wide), and there is no aggregate route across runs yet.
An adaptive run (`AGENT_PATH_ORCHESTRATION=adaptive`) also carries one `orchestration.outcome` event once its
path decides it: the route, escalations, anomalies, stop reason and end state (ADR 0016). A run's newest such
event is its outcome. Phase artifacts have no API route: the worker writes `artifacts.jsonl` beside each run's
workspace (plan/build/verification, plus full context manifests for an adaptive run), and the desktop
control plane reads that file from the registered project folder. Expose an artifact route only if the API
must serve a worker on another machine; the current desktop app treats a missing local file as "no artifacts",
never as an empty result.
