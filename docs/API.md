# Control-plane API

`apps/api` is the operator's HTTP surface over the engine: submit runs, read their status and timeline,
decide approvals, flip the kill switch, acknowledge alerts, and follow the event log live. Before it
existed, none of these had a channel: approvals and kill switches were written only by tests, and run
status could be read only from the database.

It is a [Hono](https://hono.dev) app (`apps/api/src/app.ts`, `createApp(deps, config, options)`) over
ports the API declares (`apps/api/src/ports.ts`), satisfied structurally by the Postgres stores in
`@buildasaas/memory` and by `InMemoryControlPlane` (`apps/api/src/fakes.ts`) in tests. Request and
response shapes are the zod schemas in `@buildasaas/contracts` (`packages/contracts/src/index.ts`),
the same ones the UI parses.

It also serves the built operator console (`apps/control-ui/dist`) as static files on the same origin
and port, so one command and one URL open the whole app with no CORS. The static middleware is mounted
only when a build is present; the console's SPA fallback excludes `/api/*`, so a mistyped endpoint stays
a JSON `404` rather than becoming a `200` HTML page.

## Running it

```bash
docker compose up -d                       # Postgres + Redis
pnpm --filter @buildasaas/api build
API_TOKEN=<24+ chars> DATABASE_URL=... REDIS_URL=... node apps/api/dist/main.js
```

`pnpm start` runs the whole stack — containers, console build, API and worker — and prints the URL and
token; see `README.md`.

The console is served from `CONTROL_UI_DIST` when set, else from the sibling app's `dist`, resolved from
the repository root (so the API does not depend on the directory it was started from). With no build
present the API boots anyway and logs `console not built`, serving `/api` only; `CONTROL_UI=0` disables
the console explicitly. The resolved directory is reported on boot (`console served from <dir>`).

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
| `GET /api/runs/:id/deployments` | Every deployment record for the run, newest first. `404` for an unknown run, and `404` when this API has no deployment wiring — never an empty list, which would claim the capability exists and found nothing |
| `GET /api/deployments/:id` | One deployment in full: `state`, `reason`, the preflight findings, the verification checks, and the loopback `endpoint` its provider recorded. `404` when absent |
| `GET /api/projects/:id/deployments` | Every deployment of a **product**, newest first. This is what the console's Deployment card and Projects row read, because a deployment belongs to the product: a deploy starts its own release run, so reading by run would show "not deployed" on the run whose product is live. A project with none is an empty list — a project id is derived, not an entity |
| `POST /api/runs/:id/deploy` | `{service, environment}` → `202 {runId, sourceRunId, productId}`. The **launch path**: it enqueues one `release` run whose two stages are `build-image` and `deploy`, and does not call the provider. `404` unknown run; `400` when the run is not `succeeded` or carries no `productId`. It approves nothing and builds no release of its own: the deploy stage reads the image the build stage recorded (`fromRun`), and the approval is read from the approval system's records |
| `GET /api/approvals` | The pending inbox, oldest first |
| `GET /api/governance/patterns` | Per gate, from the last 1,000 decided approvals: approved / denied / edited counts, median decision latency, and whether the history is one-sided (`always-approved`, `always-denied`, `mixed`, `too-few` under 10 decisions). **Analysis only** — it never changes a gate or decides anything |
| `GET /api/knowledge/regressions?projectId=<id>` | Where one project's recorded failures cluster: per file, the rejected changes that touched it and the checks that failed with them; per check, the files it caught; and, for a file with two or more failures, which checks to run first or that a regression test is missing (every check passed and a reviewer still rejected it). `projectId` is required (400 without it); the shared layers and that project's own are read, as retrieval reads them. **Analysis only**: it never runs a test, changes a check or blocks a change |
| `GET /api/knowledge?projectId=` | The knowledge the system holds, as a list a person reads: the shared layers (`global`, `external`) plus one project's own when `projectId` is given. The embedding and the full provenance blob are not part of this view. Read-only |
| `GET /api/projects?limit=` | **Derived, not stored**: there is no `project` table, so a project is the runs sharing a `productId`. Per group: run count, how many are still active, the newest run's status and id, last activity, and the model spend those runs recorded — `null` when none of them recorded any, because "no usage recorded" is not a spend of zero. Runs with no `productId` form their own row rather than being dropped |
| `GET /api/system/health` | The aggregate the console's status pill and System Health page read: database liveness, queue depth (`null` when this API has no queue, which is not an idle queue), engaged kill switches (with the global one, if any), unacknowledged alert count, whether a console build is served, and the worker subsystems the deployment registers. Every field is measured when the request is answered; `ok` is the database plus the absence of a global stop. Answers `200` even when unhealthy — the body says so |
| `GET /api/settings` | The **effective non-secret configuration**: operator and roles, provider/model name and published price per million tokens, cost cap, the reviewer route and family, the policy allowlist, sandbox image and egress hosts, and the configured roots. A base URL is reduced to its **host**, so a credential embedded in one cannot ride along; no key, token or password is read at all, and the whole view is passed through the telemetry scrubber as a second line. `404` when the deployment exposes no configuration |
| `POST /api/approvals/:id/decision` | One of four outcomes. `{outcome:'approved', rationale?}`; `{outcome:'denied', rationale}` — a denial must say why; `{outcome:'revise', rationale, feedback}` — re-plan with this instruction; `{outcome:'edit-plan', rationale, plan}` — this text *is* the plan. `revise` and `edit-plan` both require a rationale and a non-empty body: "revise" with no instruction is a denial in another label, and an empty plan is not an edit. `404` unknown, `403` when the operator lacks a required role, **`409` when already decided** |
| `GET /api/kill-switch` / `PUT /api/kill-switch` | List, or set `{scope, scopeRef, enabled, reason}`. `global` takes no `scopeRef`; `product`/`agent` require one |
| `GET /api/alerts?unacked=true` | `alert.raised` events, newest first, with their acknowledgement |
| `POST /api/alerts/:seq/ack` | `acked` or `already-acked`; `404` for a sequence that is not an alert |
| `GET /api/stream` | Server-sent events (below) |

A decision is atomic: `PostgresApprovalStore.decide` updates only while `decided_at IS NULL`, so of two
concurrent decisions exactly one lands and the other answers `409` (proved against Postgres in
`packages/memory/src/control-plane.integration.test.ts`). `record`, which upserts, is not used for this.

### What each outcome does to a plan

`revise` and `edit-plan` are the two ways a human changes a plan at the `agent_path.clarification` gate, and
they are different operations rather than two labels for one:

- **`revise`** keeps the gate history honest and costs a planner call. The worker emits `agent_path.revised`
  (revision number, the instruction, and the plan it replaces), re-runs the planner with that instruction, and
  emits `agent_path.replanned` with the result. The loop is bounded by `AGENT_PLAN_MAX_REVISIONS` (default 3);
  when the budget is spent the run ends **`unresolved`** with `stopReason: 'plan-revision-exhausted'` — never
  `succeeded`, and never approved by attrition.
- **`edit-plan`** calls the planner **not at all**. The text in the body becomes the plan verbatim, the worker
  emits `agent_path.plan-edited`, and the plan artifact records `authoredBy: 'human'` (a model-written plan
  records `'model'`) so a later reader knows the consistency guarantee changed: a human-authored plan is not
  re-checked against the specification by the model. That is the point of the option.

`edit-plan` is **stored** as the pre-existing `edited` outcome, so the governance counters at
`GET /api/governance/patterns` keep reading it unchanged; the raw decision is on the `approval.decided` event's
`decision` field. `revise` is stored as itself. The `feedback` and `plan_text` columns are read only on the
single-approval `get`: a list of a thousand approvals carries no plans.

Both are **hidden** on a non-clarification gate (`agent_path.stopped`, `deploy`): re-planning a candidate that
has already stopped is an operation that does not exist, and re-planning a deploy has no plan to change. A
proposal at any other gate reaches the same code and is treated as a decline, which is the fail-closed reading.

## Deployed products: `/apps/<projectId>/`

A product a run deployed is reached through the API at `/apps/<projectId>/` — one origin, no CORS, and
nothing published on a second port. The route is behind the **same bearer token** as `/api/*`: a product is
model-written code, and the console is acting on the operator's behalf when it opens one.

- The id resolves to the project's youngest `succeeded` deployment, and to the **loopback port that record
  carries** (recorded by the provider when it put the release in place, migration `0022_deployment_endpoint`).
  A project with no succeeded deployment, or one whose deployment recorded no endpoint, is `404`. No port is
  guessed, and a previous success is not resurrected after a failure.
- The prefix is stripped before forwarding (`/apps/x/a/b` → `/a/b`, `/apps/x/` → `/`), and a `Location` the
  product sets is rewritten back under the prefix so a redirect cannot escape it.
- **`GET` and `HEAD` only by default** (`PRODUCT_PROXY_METHODS`). A generated product inherits none of this
  repository's trust, so giving it write access through the operator's console is an opt-in, not a default.
  Anything else answers `405` with the methods that are proxied.
- The operator's `Authorization` header and cookies are **never** forwarded: the token reaches the proxy,
  never the product.
- A deployment whose recorded port no longer answers is `502` with the deployment id and the port; one that
  does not answer within `PRODUCT_PROXY_TIMEOUT_MS` (default 15 s) is `504`. Nothing is cached.

## The live stream

`GET /api/stream` tails `event_log` by sequence. It first sends `event: ready` with the starting
sequence, then one `event: event` per row with `id: <seq>` and the event as JSON. A client resumes with
`Last-Event-ID` (browsers send it automatically) or `?since=<seq>`, so a reconnect neither replays nor
skips. A new client starts at the chain's tip, not at genesis. It polls every `API_STREAM_POLL_MS`.

## Not yet served

A run cannot be **paused or stopped** through this API. There is no pause control, deliberately, because
a pause needs a queue-side effect that the workflow engine does not implement: shipping a button that
writes a flag no worker reads would be a control that does nothing. Stopping work is done with the kill
switch, which the policy engine consults on every stage.

A run's **model spend** is durable and read through the timeline: the worker's agent path appends one
`model.usage` event per completed model call (`stage`, `role`, `specialist` — planner, coder, qa or
reviewer, read from the prompt version, so the record is also the run's log of who was invoked — `provider`, `model`, `tokensIn`,
`cachedTokensIn`, `tokensOut`, `reasoningTokens`, `costUsd`, `latencyMs`; a figure the model port did not
report is `null`, never 0), so `GET /api/runs/:id/events` carries it and the console's run page sums it by
stage. One limit: a call that failed before the provider answered is not in it (the gateway's in-memory
`InMemoryCostLedger` keeps those attempts, process-wide). `GET /api/projects` aggregates these per
project from the same events.
An adaptive run (`AGENT_PATH_ORCHESTRATION=adaptive`) also carries one `orchestration.outcome` event once its
path decides it: the route, escalations, anomalies, stop reason and end state (ADR 0016). A run's newest such
event is its outcome. Phase artifacts have no API route: the worker writes `artifacts.jsonl` beside each run's
workspace (plan/build/verification, plus full context manifests for an adaptive run), and the desktop
control plane reads that file from the registered project folder. Expose an artifact route only if the API
must serve a worker on another machine; the current desktop app treats a missing local file as "no artifacts",
never as an empty result.
