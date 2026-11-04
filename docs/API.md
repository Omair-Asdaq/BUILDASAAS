# Control-plane API

`apps/api` is the operator's HTTP surface over the engine: submit runs, read their status and timeline,
decide approvals, flip the kill switch, acknowledge alerts, follow the event log live, and close the
reservation holds a provider attempt left behind. Before it existed, none of these had a channel:
approvals and kill switches were written only by tests, run status could be read only from the
database, and a stale hold could be found only by editing Postgres by hand.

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
time. Credentials in query strings are refused, including on the event stream. The control UI uses
header-authenticated fetch streaming. Clients that previously used `/api/stream?token=...` must switch
to the bearer header; native browser `EventSource` cannot supply that header directly.

There is one principal, `API_OPERATOR` (default `operator`). The actor is **never** taken from a
request body — `POST /api/runs` refuses a body that names one — so a caller cannot attribute work to
someone else. The operator's roles come from `API_OPERATOR_ROLES` and are checked with
`authorizeDecision` (`packages/approvals/src/gate.ts`), the same rule the in-memory gate uses.

**The stage labels are the caller's words.** Each stage's `action` and `resource` are authorized as
supplied, and a registered handler declares the operation it actually performs: the agent path, the
research path and `package` refuse a stage that names a different one, before policy, approval, the
effect claim and the handler (`docs/POLICY-AND-GOVERNANCE.md` §2). So a run request that relabels a
handler as a cheaper action is `denied` rather than authorized — `stage.denied` on the timeline, and the
handler and its effects never run. `productId` has two layers: a stage's `params.projectId` must match the
run's product when both are given, and the request's product must match the product recorded on its own run
row, or the run fails with `run.scope_mismatch` before any stage. On top of that consistency check is the
single operator's **submission allowlist**: with `API_PROJECT_IDS` set, `POST /api/runs` requires a listed
`productId` (`400` when absent, `403` when unowned) before the run is written, and the worker re-checks the
same list through `WORKER_PROJECT_IDS` before any stage is authorized or claimed, recording
`run.scope_forbidden`. In the default `API_ACCESS_SCOPE=operator` mode, this list restricts submission
only: it does not scope existing run reads or controls. A probe demonstrated cross-project reads and
cancellation in that mode.

For a **limited project-scoped API instance**, set `API_ACCESS_SCOPE=project` and a nonempty
`API_PROJECT_IDS`. The server refuses startup without that list. Its bearer credential then permits
submission for listed projects, a run list filtered in PostgreSQL before pagination, owned run details,
owned run events and approvals, owned-run cancellation, and an owned-approval inbox and decision path.
The approval inbox filters before its SQL limit, and the decision transaction checks the stored run's
project again while taking a row lock; configured role checks still apply. Cancellation also checks
the project in its row-locking transaction. Foreign, missing and legacy unscoped runs and approvals
return `404`. Global streaming, governance, kill switches, alerts, recovery,
reservations and all unlisted routes return `403`; those control UI pages are unavailable in this
mode. When streaming is unavailable the UI periodically refreshes active data instead. New routes are
denied until explicitly scoped. `GET /api/health` remains unauthenticated.

This is one credential and one configured project set per API instance, not multi-user identity or a
complete tenant-isolation system. Keep any operator-mode instance and its token inaccessible to project
users, configure matching worker policies and isolation independently, and secure the transport and
database. Store implementations and run ownership data must be trusted. The scoped API and SQL filter
have fixture tests, not a production reverse-proxy, hostile-tenant, full lifecycle or clean-environment
security review. Ownership data and the database remain trusted, and concurrent ownership-change behavior
has not been tested against separate database sessions. Do not claim general multi-tenant isolation (FA-052).

**Where pending approvals come from.** The worker raises them through `DurableApprovalHandoff`
(`apps/worker/src/approval-handoff.ts`): a deployment stage blocked on an approval, or an agent-path
revision loop that ran out of revisions, writes a pending `approval` row naming the exact operation
(`approval.raised` is appended so the console's live stream refreshes), then waits for the decision this
API records. An approved deployment resumes the same blocked record; a denial fails the stage; no decision
within `APPROVAL_TIMEOUT_MS` (default 15 minutes) closes the row as a system escalation and leaves the stage
`unresolved` — silence is never consent.
For an exhausted agent-path revision loop, approval acknowledges the handoff for manual follow-up; it
does not convert failed required checks or review into a successful run.

Cooperating workers serialize creation of the same pending question. A newly created row and its
`approval.raised` event commit together; an optional webhook is sent afterward on a best-effort basis.
Older unannounced rows are not repaired. A shutdown of one worker waiting on a shared row can deny it
for another waiter. Older workers and custom writers do not necessarily participate in the serialization
or transactional event; see FA-068 and FA-070.

Every mutation is appended to the hash-chained `event_log` as the operator (`approval.decided`,
`kill_switch.set`, `alert.acked`), so the audit trail of a human decision is the same chain that records
the engine. The record is written **in the same transaction** as the mutation (`appendChained` in
`packages/memory/src/event-log.ts`): a decision, a switch change or an ack never stands without its
audit record, and a failed audit append rolls the mutation back.

## Routes

| Route | Answer |
|---|---|
| `GET /api/health` | `200 {ok:true}`, or `503` when the database does not answer. Unauthenticated |
| `POST /api/runs` | `202 {runId}` means the intent and request were recorded for worker dispatch; it does not mean Redis accepted a job or that work started. `409` on a repeated `runId`, `400` on a body that does not match `CreateRunBodySchema` or omits `productId` while `API_PROJECT_IDS` is configured, `403` for an unowned project |
| `GET /api/runs?status=&limit=&before=` | Newest first. `status` is one persisted state; there is no merged "done" |
| `GET /api/runs/:id` | The run record. **`404` when absent** — never a synthesized `pending` |
| `GET /api/runs/:id/events` | The run's timeline from `event_log` (index `event_log_run`) |
| `GET /api/runs/:id/approvals` | Every approval raised for the run, decided or not |
| `GET /api/approvals` | The pending inbox, oldest first |
| `GET /api/governance/patterns` | Per gate, from the last 1,000 decided approvals: approved / denied / edited counts, median decision latency, and whether the history is one-sided (`always-approved`, `always-denied`, `mixed`, `too-few` under 10 decisions). **Analysis only** — it never changes a gate or decides anything |
| `POST /api/approvals/:id/decision` | `{outcome:'approved', rationale?}` or `{outcome:'denied', rationale}` — a denial must say why. `404` unknown, `403` when the operator lacks a required role, **`409` when already decided** |
| `GET /api/kill-switch` / `PUT /api/kill-switch` | List, or set `{scope, scopeRef, enabled, reason}`. `global` takes no `scopeRef`; `product`/`agent` require one |
| `GET /api/alerts?unacked=true` | `alert.raised` events, newest first, with their acknowledgement |
| `POST /api/alerts/:seq/ack` | `acked` or `already-acked`; `404` for a sequence that is not an alert |
| `GET /api/recovery/stalled?limit=&olderThanMs=&runId=&offset=` | The operator's worklist: unfinished `pending`/`running` runs and every `stage_effect` claim with no `applied_at`. `limit` 1–1000, default 200; `olderThanMs` default 0 (all unfinished runs); `runId` restricts the effect list to that run; `offset` (non-negative integer) pages the oldest-first effect list and the answer carries `nextOffset` (`null` when the page was not full). Read-only |
| `POST /api/runs/:id/resolution` | A hand-set terminal verdict for one unfinished run: `{status:'failed'\|'unresolved', reason, evidence:{workStopped:true, reference}}`. `200` with the recorded verdict and the number of stalled effects, `404` unknown run, **`409` when the run is already terminal**, `400` for a body that does not match `ResolveStalledRunBodySchema` |
| `POST /api/runs/:id/claim-escalation` | Records one stalled claim for follow-up: `{stageKey, effectKey, reason, evidence:{workStopped:true, reference}}`. `200 {outcome:'escalated', ownerToken}`, `404` unknown claim, **`409` when the claim is already applied**. `ownerToken` is `null` for a pre-`0019` claim |
| `POST /api/runs/:id/claim-resolution` | Resolves one stalled claim from the operator's attestation: `{stageKey, effectKey, outcome:'applied'\|'not-applied', evidence:{reference, detail?}}`. `200` with the recorded resolution — `result` is `applied`, `already-applied` or `rearmed` — `404` unknown claim, **`409` when `not-applied` is attested for a claim that is already applied** (nothing is deleted), `400` for a body that does not match `ClaimResolutionBodySchema`. **`not-applied` re-arms the effect** and is an explicit override of at-most-once (below) |
| `POST /api/runs/:id/cancel` | Records a durable cancellation **intent** for a run that is still open: `{reason?}`. `202 {runId, status:'cancel_requested', cancelRequestedAt}` for a new intent, **`200` with the same** for one already recorded (idempotent), `404` unknown run, **`409` when the run is already terminal**, `400` for a body that does not match `CancelRunBodySchema`. A running stage's model or sandbox call is aborted (within the poll interval, below) and the stage then stays `unresolved`; no claim is released, completed or re-owned and no effect is changed |
| `GET /api/model/reservations?status=&limit=&offset=` | The durable reservation holds, oldest first. `status` is one of `open`/`settled`/`released` (absent: all of them), `limit` 1–1000 (default 200), `offset` a non-negative integer. **Read-only**: it settles nothing and resolves nothing |
| `POST /api/model/reservations/:id/settle` | Settles one **open** hold with `{actualTokens, actualUsd, evidence:{reference, detail?}}`. `200` with the updated hold, `404` unknown id, **`409` when the hold already left `open`**, `400` for a body that does not match `SettleReservationBodySchema`, `503` when no reservation store is configured. Appends `model.reservation_settled` as the configured operator |
| `POST /api/model/reservations/:id/release` | Releases one **open** hold whose attempt never reached the provider: `{evidence:{reference, detail?}}` and **no numbers**. Same `200`/`404`/`409`/`400`/`503` shape, appending `model.reservation_released`. Nothing is recorded as spent |
| `GET /api/stream` | Server-sent events (below) |

A decision is atomic: `PostgresApprovalStore.decide` updates only while `decided_at IS NULL`, so of two
concurrent decisions exactly one lands and the other answers `409` (proved against Postgres in
`packages/memory/src/control-plane.integration.test.ts`). `record`, which upserts, is not used for this.

## Recovery of stalled work

A run whose worker disappeared, or whose effect was claimed but never recorded complete, is not
terminal — the system cannot attest to what happened, so it stays `pending`/`running` and the aged run
is only reported (`run.reconciliation_suspected`). The recovery routes are the operator's way to close
that loop, and they are deliberately narrow:

- `evidence.workStopped` is the literal `true` in `RecoveryEvidenceSchema`. Omit it, or send `false`, and
  the body is refused with `400` before any store is called. The store re-checks the same rule, because
  it is callable from any process.
- `succeeded` is not a verdict the operator may set. The verdict is `failed` or `unresolved`, and the
  audit event (`run.recovery_resolved`) is written in the same transaction as the update.
- A run verdict and an escalation do not re-apply anything, and no claim is completed, released or
  re-owned. A stalled claim stays stalled, including a pre-`0019` one with a null owner token;
  escalation only records `effect.claim_escalated`. Retrying an effect whose outcome is unknown is
  exactly what the ledger exists to prevent.
- Resolving a `pending` run drops its retained dispatch payload, so it cannot be dispatched afterwards.
- This does not fence a worker that is still live. Establishing that the work has stopped is the
  operator's evidence, not something this API can prove.

### Resolving a claim: `applied` and `not-applied`

A claim whose outcome is unknown has two honest resolutions, and `POST /api/runs/:id/claim-resolution`
is the only route that records either of them. It is a **deliberate, audited override of the claim's
at-most-once rule**, not a recovery routine:

| `outcome` | what the ledger does | `result` |
|---|---|---|
| `applied` | sets `applied_at` if it was null, in the same transaction. The claim is never deleted, and a later attempt reads `already-applied` | `applied`, or `already-applied` if it was already set |
| `not-applied` | deletes the stalled `stage_effect` row **only while `applied_at IS NULL`**, under `SELECT … FOR UPDATE`, so a new attempt can claim the effect again with a **new owner token** | `rearmed` |
| `not-applied` on an applied claim | nothing is deleted; the applied record wins and the answer is `409` | `already-applied` |

What that means in practice, and what it costs:

- **Re-arming can duplicate an effect.** The ledger cannot tell whether the side effect happened; the
  operator's evidence is the only reason to believe it did not. If that attestation is wrong, the next
  attempt applies the effect a second time. That is the whole risk, stated plainly, and it is why the
  route is one claim at a time, requires a named `evidence.reference`, and is never called by
  reconciliation or by any automatic sweep.
- **An applied claim is never deleted.** Not by this route, not by a concurrent re-arm: the delete runs
  only when the row's `applied_at` is still null under the row lock. A completion that lands while the
  operator is deciding therefore wins, and the route answers `409`.
- **A stale owner cannot touch a re-armed claim.** The replacement is inserted by the next `claim` with
  that attempt's own token, so the old owner's `complete`/`release` match nothing and raise.
- **The resolution is append-only.** `stage_effect_resolution` (migration `0023_effect_claim_resolution`)
  keeps the key, the operator's `outcome`, what the ledger did (`result`), the evidence, the actor and
  the time. A re-arm deletes the claim row, so this is the only surviving record that it existed; the
  database refuses an `UPDATE` or `DELETE` of it. The hash chain gets `effect.claim_resolved` for every
  resolution, and `effect.claim_rearmed` in addition when a row was actually removed.
- The body has **no `workStopped` flag**: the question here is whether the effect happened, and
  `outcome` answers it. `unknown` is not accepted — a resolution that resolves nothing is not a
  resolution.

## Cancellation

`POST /api/runs/:id/cancel` writes a durable **intent** — `cancel_requested_at`, `cancel_requested_by`
and `cancel_reason` on the `run` row, plus one `run.cancel_requested` audit event, in the same
transaction. It is a request about intent, not an outcome, and five things follow from that:

- **A stage that is running is asked to stop, and the call it has in flight is aborted.** The executor
  reads the intent at three boundaries it already has — before `runs.start` (a queued run), before each
  stage `claim`, and once after a stage settles — and, while a stage body runs, a bounded poll of the
  same row (`CANCEL_POLL_INTERVAL_MS`, 250 ms) fires an `AbortController`. That signal is in the stage
  context and is forwarded by the built-in paths to the `ModelGateway` request and the `SandboxRunner`
  request, so the provider call or the container is stopped instead of waiting for the boundary. The
  Docker runner kills the command and removes its container before settling.
- **Aborting a call is not evidence about its effect.** A stage whose call was aborted ends `unresolved`
  and keeps its claim, whatever its body declared; the run therefore stays `unresolved` and a human
  closes it through `POST /api/runs/:id/resolution`. `canceled` is still only written where the attempt
  can attest that it stopped without an unknown effect (a queued run, or a stage that settled on its own
  terms).
- **No claim is released, completed, deleted or re-owned.** The cancel write touches the `run` row and
  the event log and no `stage_effect` statement at all. An abort adds no claim write either: the release
  a `failed` retry-safe stage would have made is not taken, because the abort is not a verdict on the
  effect. A stage that had already applied its effect keeps its completion record; one whose claim is
  still open keeps it, so nothing retries it blindly.
- **It never re-opens a verdict.** `requestCancel` refuses a terminal run with `409` and answers a
  repeated request from the intent already recorded (`200`), so one intent produces one audit record.
  A canceled run remains cancellable-idempotent, and `POST /api/runs/:id/resolution` is still the only
  way to set a hand-made verdict.
- **The poll is a cost, and it is named.** One primary-key read of `run` every 250 ms while a body runs
  — roughly 240 reads for a minute-long model call — plus one read per stage boundary. A failed poll is
  not a cancellation: it is reported and ignored, and the boundary checks still apply.

The effect on an agent-path run is finer still: the revision loop asks the same store before each
revision, so a canceled run makes no further model call and no further workspace write, and every model
or sandbox call already in flight is aborted through the same signal.

What this does **not** do: it does not fence or kill a worker, it does not make a canceled run
re-runnable, and a **custom port may ignore the optional signal** — the guarantee is that the built-in
agent, research, sandbox and acceptance paths forward it, not that every injected implementation does.
A provider that has already received a request may still complete and bill it: the abort stops the
caller waiting, not necessarily the provider's work.

A **mesh-dispatched** stage is given the signal too. The executor forwards the attempt's signal into
`MeshOrchestrator.runStage`, the orchestrator passes it to both dispatches (producer and review), and
`AgentMesh.dispatch` settles on the abort event instead of waiting for the agent — so the stage ends
`unresolved` with its claim retained as soon as the intent is seen, and no review round or verifier
fallback starts after it. The agent's `handle` receives the same signal in `AgentDispatchOptions`, so a
worker that makes a model or tool call can forward it exactly as a local handler forwards
`StageContext.signal`. The bound is the abort itself, not the call: the poll interval to notice the
intent (250 ms), then one event-loop turn. A worker that ignores the optional signal stops being waited
for; it is not stopped.

## Reservation holds

The worker's gateways write a `model_reservation_hold` **before** each provider attempt and settle or
release it once the outcome is known. An attempt whose outcome is **unknown** — the provider reported
nothing, the caller aborted mid-call, a stream ended without its final event — keeps its hold `open` on
purpose: the provider may have processed it, so the reservation is not handed back. That is the honest
default, and it is also a cost: the route's headroom stays reserved until a human says what happened, and
a route can end up refusing calls it could afford. `GET /api/model/reservations` is that human's read, and
the two `POST` routes are the two things they can say.

| what the operator states | route | what the hold becomes |
|---|---|---|
| the attempt used these tokens and this much money | `POST …/:id/settle` | `settled`, with `actual_tokens` and `actual_usd` recorded and `settled_at` set |
| the attempt never reached the provider | `POST …/:id/release` | `released`, with `settled_at` set and **no actuals** — nothing was spent |

What these routes are, and what they are not:

- **One open row at a time.** The store's `UPDATE` is guarded by `status = 'open'`, so a hold that already
  left `open` answers `409`, keeps whatever numbers it has, and produces no second audit record. An
  unknown id is `404`; the row is never created by a settle or a release. No other row is read for
  update, rewritten or deleted, and there is no bulk form: no settle-all, no sweep, no retention policy,
  and nothing in the engine calls these routes.
- **The audit record names the configured operator**, never a caller-supplied actor: `model.reservation_settled`
  carries the hold's id, its route, the actuals and the evidence reference; `model.reservation_released`
  carries the id, the route and the evidence. The body has no `actor` field and a body that names one is
  refused with `400`.
- **The transition and audit record commit together.** An audit failure rolls back the operator's
  settlement or release. A database connection failure during commit can still leave the caller unsure
  of the outcome; check the hold and audit log before retrying.
- **Settling is not a refund, and releasing is not a cancel.** A hold is what the gateway reserved; what
  the provider actually bills is the provider's statement. A settled row says what the operator read
  there, a released row says the request never left the host, and neither is checked against anything.
  Closing a hold now does not give a **running** worker its headroom back either — the caps are
  re-applied from the open holds at the worker's next boot (`ProviderCostCaps.recover`), so the effect of
  closing a hold is felt when that process restarts.
- **`503` when there is no store.** A deployment that constructs the API without a reservation store
  answers `503` on all three routes rather than an empty list or a fabricated hold: "I cannot see the
  holds" is not "there are none".

## The live stream

`GET /api/stream` tails `event_log` by sequence. It first sends `event: ready` with the starting
sequence, then one `event: event` per row with `id: <seq>` and the event as JSON. A client resumes with
`Last-Event-ID` or `?since=<seq>`. The control UI sends the last complete frame's id when reconnecting;
an incomplete frame does not advance the cursor. A new client starts at the chain's tip, not at genesis.
It polls every `API_STREAM_POLL_MS`. The stream uses the same single-operator bearer credential as the
other routes; this is not multi-user authentication or an XSS defense.

## Not yet served

A run's **model spend** is durable and read through the timeline: the worker's agent path appends one
`model.usage` event per completed model call (`stage`, `role`, `specialist` — planner, coder, qa or
reviewer, read from the prompt version, so the record is also the run's log of who was invoked — `provider`, `model`, `tokensIn`,
`cachedTokensIn`, `tokensOut`, `reasoningTokens`, `costUsd`, `latencyMs`; a figure the model port did not
report is `null`, never 0), so `GET /api/runs/:id/events` carries it and the console's run page sums it by
stage. Two limits: a call that failed before the provider answered is not in it (the gateway's in-memory
`InMemoryCostLedger` keeps those attempts, process-wide), and there is no aggregate route across runs yet.
Phase artifacts have no route: no run kind yet produces artifacts an operator would open; they arrive
with the `product` run kind.
