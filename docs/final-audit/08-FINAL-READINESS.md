# Final readiness — NOT READY

## Updates 2026-11-06

An experimental `WORKER_DELIVERY_IDENTITY=strict` opt-in now connects the prepared bound-start path
to worker bootstrap. The default remains `legacy`, which is vulnerable to altered queue payloads.
Strict mode refuses unverifiable existing deliveries and retains request contents without a cleanup
policy; it has not been exercised with actual Redis and worker bootstrap. FA-100 remains open.
The current worker now uses transactional terminal verdict and event writes in both delivery modes;
PostgreSQL-backed processor fixtures verified rollback on injected event-write failure. The legacy
transaction does not authenticate delivery identity, other runtime consumers and old workers can retain
separate writes, and real worker bootstrap, Redis and ownership fencing remain unverified. FA-131 remains open.

An uncached full offline test command failed 11 benchmark tests because configuration C
supplied an empty acceptance adapter that the runtime correctly classified as skipped (FA-125). C now
reruns its configured visible checks and the four affected fake-provider suites pass. The hidden suite
remains a separate scorer, and the visible recheck adds latency to C. A later full offline rerun at
`4a4799c` completed all 49 tasks with
1,887 tests passed and 225 skipped. No current live comparison is established.

At `de73c62`, an uncached repository-wide build and typecheck completed all 54 tasks across 27
packages, and repository-wide lint passed. This is an offline compilation checkpoint, not a full
verification gate: no isolated Redis/Docker integration or current-code live demonstration ran.
The executor now rejects duplicate stage keys and avoids writing a generic unresolved verdict after
an unconfirmed start (FA-119, FA-122). A worker-local guard refuses overlapping agent session stages
(FA-121), but is not a distributed lease. Embedding and built-in semantic caches now distinguish
provider/model embedding identity (FA-123, FA-124); custom adapters and endpoint/account isolation
remain limitations. These changes do not resolve the durable queue-payload binding vulnerability.

An agent-mesh reviewer denial previously triggered an unguarded self-verifier; a fake verifier was
called 12 times after denial. The orchestrator now rejects unavailable reviews without that fallback
(FA-106). This is tested offline and does not establish policy coverage for other model/tool paths.
The mesh reviewer previously received only artifact metadata. It now receives a copy of the content,
verified with offline workers (FA-107); a reviewer may still ignore it or lack the original criteria.
The separate `buildAgentExecutor` helper no longer turns its simulated default worker into a passing
review with a fixed score (FA-108). This helper is not the documented service bootstrap.
Mesh reviews now receive an original task snapshot as well as the artifact (FA-110); an empty task or
an inattentive reviewer can still make the review uninformative, and reviewer transport remains a risk.
The worker's runtime now treats an acceptance adapter returning no cases as a skip, rather than allowing
a passing build to stand in for acceptance (FA-111). This was tested with offline adapters.
Restored candidates are now checked again before review instead of reusing evidence from an earlier
workspace (FA-112); mutable check effects and post-check changes still limit that guarantee.
The real agent path could previously override an explicit reviewer rejection and report accepted code
(FA-113). It now preserves rejection and reported blocking findings in offline tests. Earlier benchmark
results used the previous review policy and are not directly comparable to new runs.
Verification now rejects changes to files present before the checks (FA-114), but the snapshot omits
new and excluded files and cannot fence later changes; workspace integrity remains incomplete.
Later test and review stages now compare visible files against the passing-check snapshot (FA-115),
but the comparison is not atomic and does not cover excluded paths or survive process restart.
After observed cancellation, late handler success no longer completes its effect claim, and the agent
path refuses further guarded work (FA-116). Calls that ignore cancellation may still run or hang.
Cancellation monitoring now aborts after five seconds without a successful state read and reports an
unresolved monitoring failure rather than inventing an operator cancellation (FA-117). This was tested
with fakes and a controlled slow PostgreSQL read, not a real network partition.
The executor now stops waiting after a 20-second abort cleanup grace and keeps the effect unresolved
(FA-118). This does not terminate a handler or container that ignores the abort.

The worker's queue-envelope ID check does not authenticate the request. In an isolated PostgreSQL
temporary-table fixture, an altered same-ID request reached a fake handler and completed a run under
the stored run ID (FA-100). No Redis, real project, or external effect was involved. Experimental
strict-mode request binding is implemented, but rollout and treatment of unverifiable legacy runs remain unresolved.

API, orchestrator, and worker startup can apply migrations before the worker's drain check (FA-097).
An isolated, rolled-back PostgreSQL fixture confirmed that migration `0021` rejects an unattested
old-style writer. Current bootstraps now require an operator drain attestation when `0021` is pending
on an existing effect table. That attestation is not automatic fencing; old processes can restart or
bypass it. A real mixed-version rollout was not tested, and manual draining remains required. Shared
spending limits and a current-code live demonstration also remain open.

## Updates 2026-11-03–04

The outbound classifier now rejects private IPv4 destinations encoded in the well-known NAT64 and
6to4 forms and several additional non-global ranges. Offline URL and fake-DNS regressions cover the
change; no translated network was tested. It conservatively denies all of `192.0.0.0/24`, including
its public anycast exceptions. It remains a static check, not an egress firewall. See FA-058.

Migration `0026_model_reservation_precision` removes six-decimal rounding from durable reservation
amounts and unknown-usage estimates. PostgreSQL fixture tests cover the new scale and preservation of
older stored values; previously rounded digits cannot be recovered. This does not make the budget
shared across workers or establish provider billing.

Migration `0027_approval_latency_bigint` addresses overflow when an approval waits more than roughly
24.8 days. Its SQL and API handling passed isolated temporary-table tests, but the full migration chain
and mixed-version rollout have not been tested; older readers require coordinated replacement. See FA-063.
The approval store now refuses duplicate creation IDs instead of allowing a stale record to overwrite a
decision. Cooperating current workers serialize creation of the same pending question; a PostgreSQL test
exercised two concurrently waiting connections. Older or custom writers can bypass this lock, and shared
approval shutdown remains a limitation. Newly created worker approvals and raised events now commit
together; old unannounced rows and best-effort webhook delivery remain limitations. See FA-067, FA-068
and FA-070.
Timeouts now persist an escalation so shared waiters, the stored decision and its event agree; historic
timeout rows remain denials. See FA-069.

The file workspace now rejects multiply linked regular files and rechecks its root on reads, writes and
listings. Controlled Windows fixtures demonstrated a hard-link write outside the workspace and reads
redirected by a replaced root or ancestor before the fixes. The workspace class now refuses linked
ancestors on its file and snapshot operations, and the worker checks before creating a run workspace.
Filesystem checks remain vulnerable to concurrent path changes and do not establish complete project
isolation; see FA-072 through FA-075.
For a root worker, workspace ownership changes now follow path validation and a hard-link preflight;
the checks remain non-atomic and real root ownership operations have not been tested (FA-076).
The worker now also checks sandbox request validity and an already-aborted signal before ownership
preparation; in-progress synchronous ownership changes remain non-cancellable (FA-078).
The Docker argument builder also rejects linked workspace ancestors, tested without launching Docker;
hard-linked files and mount-time races remain open concerns (FA-077).
The runner now also preflights workspace hard links before launching Docker (FA-082); real container
behavior, mount-time races and compatibility with hard-linked dependency trees remain unverified.
The combined launcher now requires both child processes to report bootstrap completion before probing
HTTP or sending its smoke token (FA-083). A loopback occupied-port test passes; real service startup
with this handshake remains unverified.
At code commit `1d57535`, a single real zero-priced Beam request succeeded through the model gateway
and guarded transport; this was not an application workflow or an end-to-end demonstration. See
`evidence/beam-gateway-2026-11-04.md`.
Large prompts no longer have their input estimate clipped by the output-token ceiling (FA-084); the
estimate remains heuristic and neither shared-worker enforcement nor provider billing is established.
Both built-in model adapters now redact their configured credential from provider error messages
(FA-085); this does not establish comprehensive secret handling for all outputs and transports.
The same adapters also sanitize their credential in visible transport and stream failure messages;
error properties, other encodings and custom adapters remain outside that guarantee.
At `cd703d4`, the uncached workspace build and typecheck passed 54 tasks; offline gateway, worker,
API and sandbox suites passed with service-gated tests skipped as documented in `PROGRESS.md`.
This does not verify the full migration chain, real services or the current-code demonstration.
Project-scoped event and approval reads now recheck ownership in their PostgreSQL data queries
(FA-086). This closes the demonstrated between-operation fixture leak; it does not establish complete
multi-tenant isolation or fence a concurrent ownership change beyond the statement snapshot.
Uncached embedding provider calls now fail closed when gateway budget or reservation controls are
active (FA-087). This avoids an unaccounted call but restricts embeddings; it is not shared accounting.
Historical live governance and verification counts were inferred from task labels and configuration,
not observed (FA-088). Current reports mark those live metrics unavailable until instrumented.
Service verification now requires explicitly designated loopback fixture targets before its global
epoch-reset test; that attestation cannot prove the services are disposable, and the full gated run and
updated CI workflow remain unverified (FA-079).

The model gateway's default transport now checks DNS answers at socket connection and does not follow
redirects; the previous guard checked only the initial URL. Loopback and injected-DNS tests cover these
paths. The default research fetcher also checks the DNS answers used at connection; tests exercise a
changing DNS answer and a policy change during that lookup. This is not a complete outbound firewall:
custom transports can bypass it and the address classification is not exhaustive.

The model gateway no longer estimates a capped model's price from another model on the same
provider, and its per-token estimate includes the configured cached-input rate. This is still not
a hard spending limit: token estimates and configured prices may differ from provider billing,
accounting is process-local across workers. Unpriced uncapped calls now report unknown cost and keep
their durable hold open for operator reconciliation; see FA-053 and FA-060.
If a route is later capped, worker recovery now refuses an open hold for that route without a USD
estimate instead of treating it as zero. This does not recover settled spend or share a cap between
workers; see FA-062 and FA-054.
The streaming gateway now surfaces a call-wide token-budget refusal without treating it as a provider
failure; its budget is still process-local and optional. See FA-071.
The UI labels unknown and partial costs explicitly and does not round tiny positive estimates to
zero, but its events may omit failed attempts and failed event writes. See FA-061.

The control UI's live event stream now uses a bearer header instead of placing the operator token in
the URL. The API no longer accepts query-string tokens, so older stream clients must migrate to a
header-capable client. A loopback HTTP test covers the API stream, and isolated UI tests cover
reconnection; a real browser and reverse-proxy deployment have not been tested. The single shared
operator credential and browser storage still do not provide multi-user authentication or protect
against XSS.

The default operator mode still exposes existing runs and controls across projects. An explicit limited
`API_ACCESS_SCOPE=project` mode now filters run and approval lists before SQL pagination, scopes run reads,
cancellation and approval decisions, and denies global controls and streaming. Cancellation and approval
decisions also recheck project scope in their database transactions. Its tests include a PostgreSQL temporary-table
fixture; the UI now polls active data when streaming is unavailable. It does not provide per-user identity,
the full UI, or end-to-end tenant isolation. Other
surfaces and the worker/sandbox boundaries require further work. See FA-052.

The control UI now lets an operator request cancellation for a pending or running run. It reports the
request separately from the final run status and warns that cancellation does not undo effects or
guarantee an immediate stop. UI and HTTP-client tests use fakes; the new screen has not been exercised
against a running API. The recovery and reservation controls remain API-only. The verdict remains
**NOT READY**; the evidence below predates this UI change unless explicitly stated otherwise.

On 2026-11-03, a provider-backed rehearsal on code commit `c361162` completed a small manually seeded
addition task using DeepSeek and Beam. The first attempt failed at a policy denial; a second succeeded
after the demo policy was corrected. This is a single controlled fixture, not a clean-clone test or a
controlled benchmark. See `PROGRESS.md` for both run IDs, cost estimates and limits.
Many evidence directories cited below are local untracked files and are not reproducible from this
commit alone.

Operator reservation settlement and release now append their audit event in the same PostgreSQL
transaction as the hold transition. Isolated database tests cover audit failure, concurrent decisions,
and an API request using the PostgreSQL store; a connection failure during commit can still leave the
caller uncertain of the outcome. This does not reconcile operator attestations with provider invoices.

## Verdict: **NOT READY** for deployment

The following evidence and numbered gaps were recorded on 2026-11-01 at earlier revisions; they are
historical, not verification of the latest commit. The updates above and `PROGRESS.md` record later
changes and their narrower checks. In particular, a successful small provider-backed rehearsal was
recorded on 2026-11-03 at `c361162`; it predates the latest code and was not a clean-environment run.
Full current-revision migration, end-to-end and deployment verification remain outstanding. The
following describes the historical state at the time of that earlier assessment:
the recovery path (FA-048), the mixed-version drain guard (FA-049), the FA-045 concurrency fix, the
`0021` rollback interlock, cancellation and in-flight abort, mesh authority, claim re-arm, durable
unknown-usage accounting, the per-route cost hold, the reservation-hold operator API, operator paging, the
single-operator project allowlist, the OpenAI-compatible provider idempotency fence, the
policy-binding/registration work, the
internal-approval boundary and its request-bound approval are implemented and shown failing before their
fix.

It is a statement that the system does not yet meet the deployment bar — an approved live-model
comparison, a production deployment and soak, per-resource (per-call) internal approvals, **multi-tenant**
authenticated project ownership (the single-operator allowlist only restricts submission), a fence stronger than the
epoch attestation, a durable **token** budget (the per-route cost hold is durable), a custom mesh port that
implements `requiredAuthorization`, a provider-side fence for Anthropic (the OpenAI-compatible path has
one), and operator UI for the recovery and cancellation paths (paging is implemented) remain outstanding.
The at-most-once contract for external effects is recorded (item 1), not a defect.

The FA-049 rollback residual is closed at the database by migration `0021_stage_effect_epoch_guard`
(gap 3, `evidence/rollback-interlock-2026-11-01/`). The policy-binding, recovery, cancellation, mesh,
re-arm and accounting passes are committed in the `final-audit` history; their commands, counts and
inventories are in the matching evidence directories.

The deployment/rollback rehearsal behind gap 9 was executed against the real `docker compose` provider
with real Docker, the real Postgres store and the real event chain —
`evidence/deployment-rehearsal-2026-11-01/` (55 assertions, 0 failed). It is a **local compose
rehearsal**: no production, no provider, no registry and no traffic switch.

The 2026-11-01 assessment recorded no production deployment or publication. Later provider-backed
rehearsals incurred small estimated costs, recorded in `PROGRESS.md`; estimates are not invoices.

## Historical evidence recorded on 2026-11-01

| Claim | Evidence |
|---|---|
| The commit builds and typechecks | `turbo run build typecheck --force --concurrency=1` → **54/54 tasks, 0 cached**, exit 0 — in the working tree and again in a `git archive` copy of `8daf142` |
| Every package's suite passes | Final `pnpm verify` serial rerun after the reservation-hold operator API (`cb62d47`) → **27/27 packages exit 0**, no gated suite skipped: runtime **264**, worker **287**, model-gateway **167**, memory **185**, API **51**, contracts **14**, acceptance image **8/8**, deployment compose **3/3**. The earlier `8daf142` matrix (1,573 passed / 26 skipped) is historical |
| Service-gated suites actually run | `node scripts/verify-db.mjs` → **27 gated suites / 7 packages, 24 RAN, 3 named GATED OFF**, exit 0; the 3 were run manually (`SANDBOX_DOCKER=1` ×2, `DEPLOYMENT_DOCKER=1`) → 5 + 1 marker skipped, 3, 3 |
| The acceptance image scores against the real runner | `LIVE_ACCEPTANCE_DOCKER=1` benchmark suite → **8/8**, exit 0 |
| The agent path's live wiring works without a provider | `corepack pnpm verify:live` → **9 checks**, exit 0, deterministic fake model, no network |
| The new tests fail without their fixes | FA-045: 2 interleave regressions fail with the whole-row write restored. FA-049: 7 fail (all 3 real PostgreSQL+Redis cases) with the refusal neutralised. Both restored green |
| Operator recovery works against PostgreSQL | `recovery.integration.test.ts` 8 passed — listings, evidence-gated verdicts, `already-terminal`, dispatch payload cleared, escalation leaving the claim untouched, `PostgresEventLog.verify()` valid, run-store `run-store.test.ts` 11, API routes 24 |
| The drain/epoch guard works against PostgreSQL + Redis | `drain.integration.test.ts` 3, including `bootstrapWorker` refusing to boot beside a live consumer and recording `0019_effect_claim_owner` once drained |
| The committed tree runs as a system | Offline install (`--frozen-lockfile --offline`, 6.5 s), build, then real API → BullMQ → real worker on a fresh database: `serve:smoke` run `succeeded`; a fake-model run `run-fe1fe7a1…` `succeeded` with 6 events, 3 `model.usage`, 1 applied `stage_effect` row with an `owner_token`, event chain valid. Evidence: `evidence/demo-2026-11-01-fake-model/` |
| The benchmark harness is sound and reproducible | `self-test` → **54 checks**; synthetic A/B/C on the test split (144 runs each) with paired bootstrap and sign test; a re-run of A produced a byte-identical results file. Evidence: `evidence/benchmark-2026-11-01-offline/` |
| A release is deployed, verified and rolled back against real Docker | `node scripts/rehearse-deployment-compose.mjs` → **55 assertions, 0 failed**: deploy by digest `succeeded` with the running digest confirmed by `docker inspect`, rollback `rolled_back` with `mechanism=redeploy-artifact` and `rollbackOf` naming the reverted deployment, three non-success directions recorded honestly (`failed`, `rejected`, `rejected`), `PostgresEventLog.verify()` valid over 36 events. Gated compose suite with `DEPLOYMENT_DOCKER=1` **3/3**; package with both gates open **107/107, 0 skipped**. Local Compose only. Evidence: `evidence/deployment-rehearsal-2026-11-01/` |

## Historical contract and gaps recorded on 2026-11-01

The at-most-once contract and gaps below describe that assessment. Later changes may address parts of
individual gaps; consult the updates above, defect register and progress log before treating a detail
as current. The overall verdict remains NOT READY.

1. **Contract (recorded 2026-11-01): at-most-once, no exactly-once claim.** `owner_token` fences ledger
   mutations *between attempts* only: it is not a lease, and an effect that already ran is untouched by
   it. An ack lost in flight is still a duplicate execution (R7). This is the product contract for
   arbitrary external effects (`09-FENCING-TRADEOFFS.md`); per-integration fencing/idempotency may be
   added where the target supports it, and the readiness claim does not imply exactly-once. The built-in
   agent path now derives a **provider idempotency key** from the stage attempt's claim owner and call
   index (`StageContext.fenceToken`), route-scopes it in the gateway, and the OpenAI-compatible adapter
   sends it as `Idempotency-Key`; a provider that does not support the header (Anthropic today) ignores
   it. This is per-integration fencing for one provider, not a general external fence.
2. **A claim whose outcome is unknown can be resolved by an operator, and that resolution is an
   override of at-most-once.** `POST /api/runs/:id/claim-resolution` now acts on the evidence rather
   than only recording it: `applied` sets `applied_at` (never deleting the claim), and `not-applied`
   deletes the stalled row **only while it is still unapplied** under `SELECT … FOR UPDATE`, so a later
   attempt can claim the effect again with a new owner token — a re-arm. The resolution is append-only
   in `stage_effect_resolution` (`0023_effect_claim_resolution`, trigger-protected against
   `UPDATE`/`DELETE`), because a re-arm deletes the very row it is about
   (`evidence/rearm-2026-11-01/`). **This is deliberate and dangerous in exactly one way:** the system
   cannot verify that the effect did not happen, so a wrong attestation lets the next attempt apply it
   twice. Re-arm is therefore never automatic — no reconciler, sweep or worker calls it — requires a
   named evidence reference, cannot remove an applied row, and leaves a stale owner unable to complete
   or release the replacement. A run's verdict is still closed separately by
   `POST /api/runs/:id/resolution`, and no re-arm reopens it. What remains: an operator UI for the
   route, project scoping on the worklist (offset paging is implemented), and the fact that neither
   attestation is verifiable by the system (FA-048 residual).
3. **Mixed old/new workers are refused, not made compatible.** The boot-time check depends on what the
   queue can report: a Redis without `CLIENT SETNAME` yields no worker count, and a dead worker's locked
   job makes the check refuse until the lock expires. The rollback half of this gap is closed at the
   database: migration `0021_stage_effect_epoch_guard` makes `stage_effect` refuse any write whose
   session does not attest the epoch, so a pre-`0019` build's claim, completion and deletion raise
   instead of succeeding silently (`evidence/rollback-interlock-2026-11-01/`). It is an attestation,
   not a fence — a writer that sets the setting deliberately, or a role that can `DROP TRIGGER`, is not
   stopped — and applying it while old workers are live makes those workers fail, so the drain order in
   `docs/DEPLOYMENT.md` §8 still has to be followed before the migration lands (FA-049 residual).
4. **At the 2026-11-01 assessment, the benchmark comparison was modelled, not measured.** The
   A/B/C comparison used the harness's synthetic executor, which stamps every record *"a modelled result,
   not a scored one"*. A live comparison needs `LIVE_MODEL=1`, provider keys and an approved per-route
   spend cap; no live comparison was attempted in that assessment. Subsequent small live rehearsals
   were not controlled benchmark comparisons; see `PROGRESS.md`.
5. **The failure matrix is largely exercised, and cancellation is now executed as a path that reaches a
   call in flight.** Eight rows have executed evidence — model API failure, timeout, malformed output,
   budget exhaustion, sandbox startup failure, revision-limit exhaustion, an injected mid-stage
   PostgreSQL outage and cancellation — in `07-KNOWN-LIMITATIONS.md` and
   `evidence/failure-matrix-2026-11-01/`. At that assessment cancellation was uncommitted work (
   `evidence/cancellation-2026-11-01/` and `evidence/in-flight-abort-2026-11-01/`): a durable intent
   (`0022_run_cancel` plus a `run.cancel_requested` event), `POST /api/runs/:id/cancel`, executor
   boundaries before `start`, before each stage `claim` and after a stage settles, an agent-path revision
   hook, and a 250 ms poll that aborts the model or sandbox call a running stage has in flight (the
   transport combines the caller's signal with its own timeout; the Docker runner kills the command and
   removes its container). Claims are still never released, completed, deleted or re-owned, and
   `canceled` is written only where the attempt stopped without an unknown effect — an aborted stage is
   `unresolved` and leaves the run `unresolved` for a human. What it is not: a custom port that ignores
   the optional signal is not aborted, no worker is fenced, and a provider that
   already received a request may still complete and bill it. A cancellation UI was added later and has
   not been tested against a running API; see the update above. **A mesh-dispatched stage receives the
   signal too** — the executor forwards it into `MeshOrchestrator.runStage`, the mesh settles the
   dispatch on the abort rather than on the agent's promise, no review round follows, and the stage ends
   `unresolved` with its claim untouched (`evidence/mesh-abort-2026-11-01/`); a worker body that ignores
   the signal it is handed stops being waited for, not stopped. Docker-daemon startup failure and a
   genuine server outage remain unexercised; a skipped scenario is not a pass.
6. **Policy binding is enforced for the built-in handlers, for module-loaded handlers and for mesh
   dispatch; one gap remains named, the internal-approval blocker is closed with a stated bound, the
   stage boundary probes declared internal actions, and isolation is not claimed.** Every effectful
   built-in handler
   declares the action/resource it performs — agent path, the four research stages, `specify`, `package`
   and the deployment stages — so a forged stage label is `denied` before the handler, its approval and
   its effect (`evidence/policy-binding-2026-11-01/`, `evidence/policy-registration-2026-11-01/`). The
   **deployment handler** declares a resolver over the stage context rather than a static resource: it
   derives `request_deploy`/`request_rollback` on `deployment:<projectId>:<environment>` from the stage's
   own target params, so a stage labelled `read` or naming another target is refused before the effect
   claim, while `DeploymentService` remains the authority for the `deploy`/`rollback` it performs and
   re-checks it from trusted state immediately before the provider call. **A generic sandbox handler
   requires** `authorization.resource` and cannot be constructed without it, and **every `WORKER_HANDLERS`
   module handler must declare** a binding or `readOnly: true` — the loader refuses the module at boot
   otherwise, which is a deliberate fail-closed break for operator modules that say nothing.
   **A mesh-dispatched stage is bound to its card**: the agent skill declares the policy action/resource
   (`AgentSkill.authorization`), the executor reads it from the mesh and denies a stage whose label is
   missing or different *before* the effect claim, and `AgentMesh.dispatch` requires an authorizer
   (`AgentMeshOptions.authorize`) and authorizes the card's operation itself before the agent runs
   (`evidence/mesh-abort-2026-11-01/`). The remaining gap is named in FA-013 rather than guessed: a
   **custom mesh port** that omits `requiredAuthorization` cannot authorize a mesh stage at all, so every
   mesh stage through it is denied rather than dispatched on its label. **An internal `require_approval` is
   no longer an automatic stage failure**: a handler declares the actions its body performs
   (`StageHandler.internalActions`), one stage approval names them, and an `approved` answer becomes the
   attempt's `StageContext.approvedActions`, which satisfies an internal hold for exactly those actions and
   nothing else — a `deny`, a kill switch and an undeclared action all still stop the stage
   (`evidence/internal-approvals-2026-11-01/`). **The stage boundary asks about the declaration too**: when a
   stage is allowed and its handler declares actions, each declared action is authorized once before the
   effect claim and the body — a `deny` denies the stage there (no approval, no claim), a hold becomes that
   same single question, and `allow` changes nothing — so a `read` stage under a `write` threshold asks once
   about the `model_call` it performs instead of being allowed outright and failing inside. **The policy
   approval is request-bound**: its operation line carries a 16-hex fingerprint of the stage key, action,
   resource and canonical params, so a pending approval raised for params A is not resumed for params B;
   a redelivery with identical params still resumes the same row. With that, the
   built-in agent and research paths run end to end under a threshold **for their declared actions**. The
   remaining bounds are in FA-013 rather than implied away: coverage is by action, not per resource or per
   call; a custom policy that gates by the resource of the individual call is outside the probe and can still
   hold a call inside the body; a declaration is a claim about the whole body, so an action it names is
   probed even when this attempt's params mean the body would not use it (a policy without `egress` denies
   `code`, install or not); and a custom handler, `WORKER_HANDLERS` module or mesh dispatch declares nothing,
   so its internal holds still fail its stage. The
   built-in effect seams check policy where
   the effect happens, including the two that did not — the agent path's rejected-revision knowledge write
   and a release registry push (now `egress` on the registry host). Project ids are still supplied by the
   caller. The single authenticated operator has a submission restriction, not a full ownership boundary: `API_PROJECT_IDS`
   rejects a missing `productId` (`400`) or an unowned one (`403`) before the run is written, and the
   worker re-checks `WORKER_PROJECT_IDS` before any stage, recording `run.scope_forbidden`. Multi-tenant
   per-user ownership and authentication are **not** claimed; the API still has one principal. A
   **custom port can still ignore an optional guard** — the
   per-attempt model callback, the acceptance per-case callback and the research request guard are optional
   hooks, so a deployment that injects its own implementation gets the decisions only at the seams that
   implementation consults. General policy isolation must not be claimed.
7. **The unknown provider attempt is recorded durably, and the reservation is now held durably too —
   opt-in, and still a reservation rather than an invoice.** All four
   live benchmark entry points (`run`, `calibrate`, `capstone`, `learn`) record a durable attempt intent in
   the pass ledger *before* a model can be called and finalize it as complete, incomplete or unknown after,
   with serialized atomic writes; an intent left by a crash refuses the next live preflight, and a corrupt
   ledger is still refused rather than reset (`evidence/accounting-2026-11-01/`, FA-034). The gateway's
   unknown-attempt record is now durable too, through an **opt-in** sink: `DefaultModelGateway` takes an
   optional `unknownUsageSink`, called once per invoked attempt with unknown usage — after the in-memory
   record, never instead of it — with the provider, model, route, tier, reason, the reservation it holds and
   (when the caller knows them) the run and stage. A sink failure is counted and warned with any URL
   redacted; it cannot change a call's outcome, cannot hide the in-memory record and never turns an estimate
   into a known cost. The Postgres implementation is `packages/memory/src/unknown-usage-store.ts`
   (migration `0024_model_unknown_usage`, paged reads indexed by `at` and `(run_id, at)`) and is wired into
   the two production constructions that own a pool — the worker's coder/reviewer gateways, which serve the
   agent **and** research paths, and the orchestrator's gateway; the benchmark has no pool and keeps its own
   pass ledger (`evidence/durable-accounting-2026-11-01/`, FA-024).
   **The reservation is now durable as well, through a second opt-in port.** `DefaultModelGateway` takes an
   optional `reservations` store; after the local token and per-route cost reservations and **before** the
   adapter is called it writes a hold (route, provider, model, token and USD estimates, and the run and
   stage when the caller named them — never the prompt). The hold is settled with what the provider
   reported on a known outcome, released when the attempt never reached the provider, and **left open** on
   an unknown one (no reported usage, a caller abort mid-attempt, a stream without its final event). A
   store that cannot be written fails the call closed with no provider attempt and no fallback; a failing
   settle is warned and cannot change the result; with no store the behaviour is unchanged, and the
   streamed path holds the same reservation. The Postgres store is
   `packages/memory/src/reservation-store.ts` (migration `0025_model_reservation_hold`; a row leaves
   `open` at most once, and a settled row must carry its actuals) and is wired into the worker's
   coder/reviewer gateways. `ProviderCostCaps.recover` re-applies a hold **without** the cap check, and
   `bootstrapWorker` re-applies every open hold **before it consumes** — so a restart starts with less
   headroom, a hold larger than the cap leaves zero headroom rather than free headroom, and settled or
   released rows do not come back (`evidence/durable-holds-2026-11-01/`, FA-024).
   **What this still does not establish:** the hold is a reservation, not an invoice. It does not settle
   itself, it is not reconciled against a provider's own statement, and it is not exactly-once accounting —
   a process that dies between the provider answering and the settle leaves an open row, and a **stale open
   hold conservatively keeps its route's headroom reserved** (which can cost availability, never establish a
   bill). Recovering holds reduces headroom; it is not a spending limit, because token estimates, provider
   behaviour and configured prices are not a billing bound. It is the **per-route cost** hold, keyed by
   `MODEL_COST_CAP_USD`: the **token** budget is still process-local where the worker configures none, and
   embeddings remain outside every reservation. The store is optional and only as good as the gateway
   implementation that consults it.
   **Reading and closing a hold is now an operator API, not manual SQL.** `GET /api/model/reservations`
   lists the holds (one `open`/`settled`/`released` status, paged 1–1000, oldest first),
   `POST /api/model/reservations/:id/settle` records the actual tokens and cost the operator attests to
   with an evidence reference, and `POST /api/model/reservations/:id/release` says the attempt never
   reached the provider. Both act as the configured operator and append `model.reservation_settled` /
   `model.reservation_released`; both move only a row that is still `open` (a terminal hold is `409`, an
   unknown id `404`), so no other hold changes, and a deployment with no reservation store answers `503`
   rather than an empty list. What that does **not** establish: closing a hold is an **operator
   attestation, not reconciliation** — nothing reads a provider's statement, so a settled row is what a
   human said the attempt used and a released row hands back headroom on their word. The audit entry is
   appended in the same transaction as the transition (updated 2026-11-03). There is still no
   automatic retention, no automatic sweep and no expiry: a hold nobody looks at stays reserved, and
   closing one is felt by the worker's **next** boot, when the remaining open holds are re-applied.
   Evidence: `evidence/reservation-admin-2026-11-01/`. A path that does not name its run leaves `run_id`
   NULL. Recovery of an unfinished pass intent is manual. The preflight ceiling is an estimate, not a
   provider-billing limit.
8. **The single-command full-tree gate now passes on this host.** `pnpm verify` runs
   `scripts/verify-serial.mjs`: build, typecheck, lint, the docs and diff checks, then every workspace
   package's tests one after another with one Vitest worker and the PostgreSQL/Redis/Docker gates open.
   It passed here — **27 packages**, build/typecheck/lint/docs/diff green, no gated suite skipped; the
   final rerun after the reservation-hold operator API at `cb62d47` is logged in
   `evidence/verify-serial-2026-11-01/03-final-rerun-reservation-admin.md`. `turbo run test --force --concurrency=1` still OOMs on this
   host; `pnpm test` remains the parallel path for hosts with headroom. The single-command gate no longer
   depends on memory for more than one worker.
9. **Nothing is live.** No push, deployment to a real environment, publication or provider call was made.
   A deployment and rollback **have** been rehearsed against the local `docker compose` provider with real
   Docker, the real Postgres store and the real event chain (`evidence/deployment-rehearsal-2026-11-01/`):
   a release deployed by digest reached `succeeded` with identity/health/behaviour verified and
   `docker inspect` confirming the running digest; deploying a second release and rolling back produced
   `rolled_back` with `mechanism=redeploy-artifact`, `rollbackOf` naming the reverted deployment, and the
   previous digest observed running in a *new* container; and three non-success directions were recorded
   honestly — a wrong declared digest `failed` (refused by the identity check while behaviour passed), an
   unauthorized environment `rejected` with the environment untouched and the provider never called, and a
   rollback the provider declares it cannot perform `rejected` by preflight with no effect attempted. The
   gated compose suite was run with `DEPLOYMENT_DOCKER=1` (**3 passed, 0 skipped**) and the package with
   both gates open (**107 passed, 0 skipped**); `PostgresEventLog.verify()` is valid over the 36 events.
   What that does **not** cover, and what this gap therefore still includes: no production soak, no
   rollout against a real queue, no provider or registry deployment, no traffic switch (the capability is
   `redeploy-artifact`, so a rollback is a redeploy and the service is down between the two containers),
   no run-driven deployment through `createDeploymentHandler`, no reconciliation sweep against real
   Docker, no provider-failure mode against a broken daemon, and no concurrent or repeated cycle. The two
   releases were `alpine:3` and `redis:7`, not an artifact built from this repository. The rehearsal is a
   script, not CI coverage. Details and residual risks: `evidence/deployment-rehearsal-2026-11-01/07-what-it-does-not-do.md`.

## What would move the verdict

An operator control for the cancellation path that now reaches an in-flight call (the route is API-only
and paging is implemented), a custom mesh port that implements `requiredAuthorization`, **multi-tenant**
authenticated project ownership (the single-operator allowlist only restricts submission), per-resource (and per-call)
internal approvals — a per-operation inbox with a console vocabulary and a lease — since the boundary
probe covers an action, not every resource it may touch (FA-013), a durable **token** budget (the
per-route cost hold and the unknown-attempt record are durable; the worker configures no token budget), a
fence strictly stronger than the epoch attestation (an old build cannot bypass that one; a deliberate
writer still can), a provider-side idempotency fence for Anthropic (the OpenAI-compatible path has one),
an approved live A/B/C comparison, and a **production** deployment path: the local compose rehearsal is
done, but a soak, a rollout against a real queue and a deployment to a provider or registry are not, and
the rollback it rehearsed is a redeploy rather than a traffic switch.
