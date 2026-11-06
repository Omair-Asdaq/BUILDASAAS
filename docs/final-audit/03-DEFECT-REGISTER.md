# Initial findings

## FA-024 — HIGH risk: unknown provider failures release cost reservations

**Confirmed and mitigated in process; actual billing impact unverified.** At `04c94be`, ordinary and streaming regressions simulated a connection lost after a provider attempt with no reported usage. Both showed the token and cost reservations returned to full headroom. The clean-clone Ling response also hit the old error path and produced no `model.usage` event (FA-023); its provider bill and token count remain unknown.

The gateway now retains any configured reservations after an invoked attempt with unknown usage; it records an `UnknownUsageAttempt` separately in `InMemoryCostLedger` and warns, rather than adding an estimate to the priced-cost ledger as an actual charge. A refusal before invoking the provider releases its token reservation. Regressions cover normal and streaming failures, early stream termination, a pre-call cap refusal and a later successful fallback. The complete offline gateway suite passed 112 tests. See `PROGRESS.md` for commands. Confidence is high for these simulated paths. Commit reference: see Git history.

**Residual and tradeoffs:** the holds and unknown-attempt records are in memory and reset on restart. Custom ledgers may not implement the optional unknown-attempt hook; successful fallback exposes the warning in process logs, not a durable run event. The benchmark now preserves attempts in new task records and withholds incomplete aggregates (FA-028), but its pass ledger still ignores unknown attempts. A hold can reduce availability even when a provider charged nothing. Token estimates, provider behavior and configured prices are not hard billing bounds; do not claim the cap guarantees a provider bill. Missing or partial usage in the two adapters is addressed separately (FA-025), with provider-specific accounting still unverified.

**Then (2026-11-01, committed in the `final-audit` history): the unknown attempt is recorded durably; at this point the reservation is still process-local.**
`DefaultModelGateway` now takes an optional `unknownUsageSink`, and every invoked attempt with unknown
usage is still written to the in-memory ledger **and then** handed to the sink once, with its provider,
model, route, tier, reason (`usage-not-reported`, `attempt-failed`, `caller-aborted`,
`stream-terminated`), the token and cost reservations it holds and, when the caller supplied them, the
run and stage. A sink failure is counted, warned about with any URL redacted, and changes nothing: not
the call's outcome, not the in-memory record, and never an estimate into a known cost. The Postgres
implementation (`packages/memory/src/unknown-usage-store.ts`, migration `0024_model_unknown_usage`) is
wired into the worker's coder and reviewer gateways (which serve the agent and research paths) and the
orchestrator's gateway — the two production constructions that own a pool. The benchmark has no pool and
keeps its own durable pass ledger. Evidence: `evidence/durable-accounting-2026-11-01/`, including four
non-vacuity probes.

**What is still not durable at this point, and what this does not establish:** the **reservation** — the
token hold and the per-route cost hold — remains in the gateway's process and is forgotten by a restart;
**superseded for the per-route cost hold by the next paragraph; the token budget is still process-local
where the worker configures none.** Nothing
re-establishes it, and no code treats a row as headroom. The sink is optional, so a gateway built without
one behaves exactly as before and a custom `ModelGateway` can ignore the port. The record is not a
provider invoice: the cost column is a reservation upper bound, and a provider that charged nothing still
leaves a row. There is no automatic retention and no reconciliation against a provider statement; a
`model_unknown_usage` row has to be settled by a human reading it. Markers are only as good as the
caller's attribution: a path that does not name its run leaves `run_id` NULL.

**Then (2026-11-01, committed in the `final-audit` history): the per-route cost reservation is held
durably, opt-in; the worker re-applies open holds at boot.**
`DefaultModelGateway` now takes an optional `reservations` store. After the local token and per-route
cost reservations succeed and **before** the adapter is called, the gateway opens a hold carrying the
route, provider, model, the token and USD estimates and — when the caller supplied them — the run and
stage; never the prompt. A known outcome settles it with what the provider reported (a success, or a
failure that reported usage); an attempt that never reached the provider releases it; an **unknown**
outcome (no reported usage, a caller abort mid-attempt, a stream without its final event) leaves it
**open**, and a retried attempt that reported nothing keeps its own open hold. A store that cannot be
written fails the call **closed**: the local reservations are returned, no provider is called and no
fallback is tried, because a fallback would reach a provider with the same broken store. A failing
settle is counted and warned about and cannot change the result — the hold simply stays open. With no
store configured the behaviour is byte-identical to before; the streamed path holds the same
reservation as the buffered one.

The Postgres store (`packages/memory/src/reservation-store.ts`, migration
`0025_model_reservation_hold`) writes the hold before the attempt, settles or releases only a row that
is still `open` (so a duplicate write is a no-op, not a rewrite), records the actual tokens and cost,
and lists open holds oldest first. It is wired into the worker's coder and reviewer gateways over the
worker's own pool. `ProviderCostCaps.recover(route, usd)` re-applies a hold **without** the cap check,
and `bootstrapWorker` re-applies every open hold before it consumes — so a restart starts with less
headroom, a hold larger than the cap leaves zero headroom rather than free headroom, and settled or
released rows do not come back. The orchestrator's gateway has no per-route cost cap and therefore no
recovery, which is stated in `apps/orchestrator/src/main.ts` rather than invented.
Evidence: `evidence/durable-holds-2026-11-01/`, including five non-vacuity probes.

**What this does not establish, and the residual risk:** a hold is a **reservation, not an invoice**. It
does not settle itself, it is not reconciled against a provider's own statement, and it is not
exactly-once accounting — a process that dies between the provider answering and `settle` leaves an open
row. A **stale open hold conservatively keeps its route's headroom reserved** until an operator settles
or releases it; the same holds for an attempt a provider charged nothing for. Availability can be lost
that way; a bill cannot be inferred from it. Recovering holds reduces headroom, it does not enforce a
spending limit: estimates, provider behaviour and configured prices are not a billing bound, and the
**token** budget is still process-local where the worker configures none (this pass makes the per-route
cost holds durable, keyed by `MODEL_COST_CAP_USD`, not a durable token budget). The store is optional and
the port is only as good as the gateway implementation that consults it; embeddings remain outside every
reservation. Recovery fails the boot closed if the store cannot be read, which means a database fault at
start-up is now a start-up failure.

## FA-023 — HIGH: null provider usage details abort a real model response

**Confirmed and repaired locally.** A clean local clone at `6872983` reached the provider with `inclusionai/ling-3.1-flash-1019:free`, then the plan stage became `unresolved` with `Cannot read properties of null (reading 'reasoning_tokens')`. No usage event was recorded for that response. The exact provider response and billing are unavailable, so do not infer the number of tokens used or a successful model completion. A separate advertised free Laguna model was rejected as unavailable. Both runs and their events are preserved under `evidence/demo-2026-10-31/`.

The OpenAI-compatible adapter at `packages/model-gateway/src/adapters/openai.ts:66` assumed `completion_tokens_details` was absent or an object. Offline regressions in `src/index.test.ts:601` and `src/stream.test.ts:90` reproduced the same error for null detail objects, including the streaming path. The adapter now treats absent/null reasoning details as unknown, retains reported total input/output counts, and preserves an explicitly reported zero. The complete offline gateway suite passed 106 tests; model-gateway build and targeted lint passed. After the fix, a live Ling planning call succeeded and recorded usage, although the subsequent code request failed because that model did not support JSON output mode. A separate DeepSeek/Beam run succeeded. **Residual:** unknown-usage errors now retain in-process reservations, with important accounting and persistence limits (FA-024). Commit reference: see Git history.

## FA-022 — HIGH: network-enabled checks bypassed egress policy

**Confirmed with simulated runner; targeted repair verified.** At `596f9c7`, `packages/runtime/src/agent-path.ts` authorized `sandbox_exec` for a build check but forwarded the configured check egress allowlist without authorizing `egress` for its hosts. The same allowlist reaches the worker's acceptance sandbox. In the regression at `packages/runtime/src/agent-path.test.ts:752`, a policy allowing `sandbox_exec` but denying `egress` still let a fake runner receive one network-enabled request and returned success. A second regression showed a fake acceptance port starting after egress became denied. Neither test opened a network connection.

The agent path now checks `egress` for every configured check host before each build check and before acceptance and each built-in acceptance case, in addition to `sandbox_exec`. A correctly authorized configured host remains usable; an approval-held or denied internal action fails closed. `AGENT_PATH_EGRESS` and the separately configured proxy must still allow the host. See `PROGRESS.md` for the passing regressions and worker integration results. Confidence is high for policy decisions and fake runner arguments; real proxy behavior was not exercised in this regression. Commit reference: see Git history.

**Conditions and residual:** this required a trusted operator to configure a nonempty check egress allowlist and proxy; it did not demonstrate unrestricted internet access or exfiltration. Custom acceptance ports may ignore the optional per-case callback, and the worker's kill-switch snapshot has a refresh delay. These checks do not stop already-running commands or prove the proxy is an isolation boundary. Model calls and other egress paths need separate review.

## FA-021 — HIGH: acceptance commands were not reauthorized after checks

**Confirmed with simulated policy and runner; targeted repair verified.** At `c82e136`, `packages/runtime/src/agent-path.ts` authorized each configured build check, then called the separate acceptance port without another policy decision. In `packages/runtime/src/agent-path.test.ts:697`, a fake global kill switch engaged when the build check completed; the old code still called fake acceptance once and returned success. The production worker's acceptance port can run Docker commands, but this reproduction did not run Docker or alter a real kill switch.

The runtime now checks `sandbox_exec` on `sandbox:acceptance` before calling the acceptance port and supplies a callback for per-case checks. The built-in worker `SandboxAcceptance` calls it before each command (`apps/worker/src/agent-path.ts:728`). A simulated test verifies that a policy change between cases stops the next command; the existing normal-path worker integration with isolated PostgreSQL and Redis still passes using fake model, sandbox and acceptance ports. See `PROGRESS.md` for commands. Confidence is high for the reproduced timing and these paths. Commit reference: see Git history.

**Residual:** the worker refreshes the database-backed kill-switch snapshot periodically, so a new switch is not instantaneous; these checks cannot cancel a command already started. A custom acceptance implementation can ignore the optional per-case callback, although the runtime still checks before entering that port. Standalone calls to `SandboxAcceptance.results()` without a callback do not gain this runtime authorization. An approval-required internal check fails closed rather than opening an approval inbox. Network egress authorization and other handlers require separate review.

## FA-020 — HIGH: research specification generation could be authorized as a read

**Confirmed and fixed for this handler.** At `3898a4e`, the executor selected the research `specify` handler by key while authorizing the caller's action and resource. In `apps/worker/src/research-path.test.ts:459`, a request labelled `read` succeeded even though policy allowed only `read` and `web_fetch`, not `generate`. With fake ports it made two source fetches, four model calls and one follow-up build submission after a fake operator approval. The scope-approval gate was not bypassed in this reproduction. No real web, model, build or deployment was invoked.

The handler now declares its required `generate` action and `research:specification` resource in `apps/worker/src/research-path.ts:614`; the existing executor binding refuses a mismatch before the handler or an approval is invoked. The public research request template already uses these exact values. Tests cover forged action, forged resource, a missing executor-level approval and a correctly authorized request. A real worker with isolated PostgreSQL/Redis persisted a denied event for a forged request, with source and model ports simulated. See `PROGRESS.md` for commands. Confidence: high for this handler and the tested path. Commit reference: see Git history.

**Residual:** research's other handlers, custom handlers, mesh dispatch, the correctness of each declared action, and approval scope have not been comprehensively audited. Requests using nonstandard specification action/resource values now fail closed; any such integration must be updated rather than bypassing the binding. Passing these tests does not establish general prompt-injection or tool isolation.

## FA-019 — HIGH: advisory QA failures and omissions were hidden in success details

**Confirmed and repaired for reporting; advisory QA remains non-blocking.** At `709b3ef`, a fake timed-out QA command was correctly shown to the reviewer as failed, but the resulting code-stage detail still read `2 check(s) passed; review accepted`. If the QA model produced no test file, the same success detail omitted that QA did not run. Both new regressions failed before the change. The run's code/test stage detail and timeline now state `advisory QA failed`, `skipped`, or `passed`, with bounded diagnostic text. Tests exercise the actual executor and event sink with simulated model, sandbox and workspace ports.

**Remaining limitation:** this QA path is explicitly advisory: after required checks pass, the reviewer may accept despite a failed or missing QA test, and a successful run does not mean that advisory QA passed. A reviewer discounting a generated test is not independent proof the test was wrong. This change makes the limitation visible; it does not make QA a required gate. The real-model and real-sandbox behavior of this reporting change has not been demonstrated. Commit reference: see Git history.

## FA-018 — BLOCKER: failed acceptance could be reported as a successful run

**Confirmed and repaired for the agent path.** At `981a9f2`, the revision-exhaustion approval could mark a candidate accepted after a required acceptance case failed. The `test` and `review` handlers then short-circuited and `RunExecutor` recorded `succeeded`. A regression through the actual executor with fake model, sandbox, acceptance and approval ports failed before the fix: the final status was `succeeded` despite a failed acceptance case. A separate standalone `review` stage could also return success without passing test evidence, and a plan → test → review sequence could do so without any code candidate.

Approval now acknowledges the exhausted handoff for manual investigation; it does not override failed verification or review, and the run remains `unresolved`. Test and review no longer short-circuit. Review requires passing recorded evidence and a candidate verdict produced by the code stage. The runtime regression suite passes, and an isolated PostgreSQL/Redis worker test confirms an acknowledged failed candidate is persisted `unresolved` without a successful test-stage event. That integration uses fake model, sandbox, acceptance and approval ports; it is not a live model or real approval-inbox test. **Residual:** the agent session is in memory, so after restart a missing candidate verdict fails closed rather than resuming; there is no automatic recovery workflow. Configured QA remains advisory and can fail without blocking success, but its result is disclosed (FA-019). Commit reference: see Git history.

## FA-017 — HIGH: sandbox stage could report a timeout as successful

**Confirmed with simulated runners; fixed in the inspected sandbox and agent paths.** The generic sandbox handler checked the exit code but not `timedOut`. The agent path made the same assumption in dependency installation, build checks, QA, and the worker's sandbox acceptance leg. At `24200ad`, a fake result with `timedOut: true` and `exitCode: 0` made a required build check pass and the code stage return `review accepted`; four runtime regressions and one acceptance regression failed before the correction. This result combination is representable by the runner interface; its occurrence with the real Docker runner has not been demonstrated.

The generic handler prioritizes timeout, reports an unresolved outcome and retains the effect claim. Agent-path install, build, QA and acceptance results now require both a zero exit code and no timeout. QA is advisory in the current design: at the final revision a reviewer can still accept it after seeing a failure; the final stage detail now discloses that outcome (FA-019). A definite non-zero generic command exit declares a failed stage while retaining its claim because the command may have changed state before failing. Real Docker timeout cleanup was tested separately under FA-009; this finding does not establish every other command-execution subsystem handles timeouts correctly. Commit reference: see Git history.

## FA-016 — HIGH: a caller could release an unsafe effect claim

**Confirmed and repaired at the executor boundary.** `StageSpec.retrySafe` is accepted from a request. The executor previously trusted it when deciding whether to release an effect claim after a handler error. At `a8a816e`, a deterministic concurrent-delivery regression held the first attempt before its terminal update: its handler applied a fake effect then errored, the claim was released, and the second attempt applied the effect again. The test observed two invocations instead of one.

An error now releases the claim only when the request asks for retry-safe handling **and** the trusted local handler registration asserts it. Unannotated handlers and mesh dispatch keep uncertain claims. A real PostgreSQL-backed contention test passes; the side effect itself is a fake, and Redis was present for the broader suite but the new contention case calls executors directly. An explicitly failed stage can still be `failed` with its claim retained. **Tradeoff:** built-in agent-path handlers currently do not attest to retry safety; an ambiguous error can remain unresolved even when a request template asks for retry. A handler's declaration still needs independent review, and this does not prove exactly-once execution or recovery after a crash. Commit reference: see Git history.

## FA-015 — HIGH: interleaved runs applied feedback to another project's memory

**Confirmed and fixed for the observed shared-state race.** The worker shares one agent-path `MemoryGovernor` between runs, and `packages/memory/src/governor.ts` previously remembered one process-wide `lastRetrieved` set. If project A retrieved, then B retrieved, then A supplied its feedback, A's result also changed B's retrieval score. At `71a1df1`, a deterministic in-memory regression observed B fall from 0.50 to 0.48 despite A providing only A's ID. This proves score contamination, not disclosure of B's content to A.

The governor no longer remembers a shared last retrieval. `feedback(used, outcome, retrieved = used)` updates only explicit IDs, and the agent path retains and consumes its own run's retrieved IDs. The mesh path already supplies its served IDs. An interleaved two-path regression and an isolated PostgreSQL test pass, along with package regression suites; see `PROGRESS.md`. **Residual:** IDs passed to feedback are trusted internal input, not a project-authorization boundary; concurrent read-modify-write feedback on the same item may still lose updates, and repeated explicit calls may apply feedback twice. The agent path currently treats retrieved items as unused because actual model use is not known, preserving its prior scoring behavior rather than proving adaptive benefit. Commit reference: see Git history.

## FA-014 — HIGH: research scoring wrote knowledge without write authorization

**Confirmed and fixed at this write boundary.** Research scoring is submitted as a `read` stage, but `recordFindings` wrote project knowledge without asking whether `write` was allowed. At `6638bf4`, an executor regression with a policy allowing only `read` and `web_fetch` failed because two fake knowledge writes occurred. The handler now authorizes `write` for the targeted project immediately before each observation, stops when denied or approval-held, and reports the reason and number recorded in the stage detail. Optional ranking still succeeds if knowledge recording is refused; the refusal is explicit. Tests cover denied writes, a held approval, allowed writes, and a project kill switch engaged after the first observation. The model, web and knowledge ports in these tests are fakes; a live database write authorization test is NOT RUN. A held internal write is not routed to an approval inbox and must be retried after policy permits it. This fix does not prove other memory mutations are authorized. Commit reference: see Git history.

## FA-012 — HIGH: a package stage could be authorized as a read

**Confirmed; the packaging path is fixed.** The API accepts the stage's `action` and `resource` from the authenticated operator (`apps/api/src/app.ts:54`), whereas the executor selects a handler by stage key. With the release handler enabled, submitting the `package` key with `action: read` allowed the actual package handler to run under a read-only allowlist. At `4a009e5`, a regression using the real package handler and fake builder/queue failed because the run succeeded and invoked those fakes. If configured to push, the real builder can also push an image; no real build, push or deployment was attempted in this test.

The package handler now supplies its own required action and resource (`apps/worker/src/release.ts:137`), and the executor denies a mismatch before invoking the handler or requesting approval (`packages/runtime/src/executor.ts:145`). The regression also covers an incorrect resource, missing policy permission, an approval hold and permitted packaging. A real worker with isolated PostgreSQL and Redis rejected the forged stage and stored a denied event, using fake build and release ports. See `PROGRESS.md` for commands. **Residual:** this binding is optional for other handlers; custom handlers and the mesh path have not been established safe. The handler's metadata must correctly describe its effects; binding alone does not secure wrongly classified operations or authorize every internal effect. Caller-supplied retry safety has a separate fix (FA-016). Commit reference: see Git history.

## FA-013 — HIGH: other handler actions are caller-controlled

**Confirmed; every built-in registration, module-loaded handler and mesh dispatch is now bound, the
internal-approval blocker is closed with a stated bound, and one gap remains named.** `packages/runtime/src/types.ts`
keeps handler binding optional in the type and `apps/api/src/app.ts:54` accepts the caller's stage action, so the label
a run request carries is the caller's words. The full inventory of registrations and internal effect seams
is in `evidence/policy-binding-2026-11-01/00-inventory.md`; the registration residuals closed in this pass are in
`evidence/policy-registration-2026-11-01/`; the outcome is:

**Bound at registration** (executor refuses a forged action, a forged resource or a forged project before
policy, approval, the effect claim and the handler body):

- agent path `plan`/`code`/`test`/`review` → `read/model:planner`, `write/workspace`,
  `sandbox_exec/sandbox:tests`, `read/model:reviewer` (`AGENT_PATH_STAGE_SPECS`);
- research `scope`/`collect`/`normalize`/`score` → `read/research:scope`, `web_fetch/research:sources`,
  `read/model:extractor`, `read/research:score`, matching the public template in
  `packages/contracts/src/index.ts` (`researchStages`); `specify` → `generate/research:specification`;
- release `package` → `package/image:workspace`;
- **the deployment handler** (`packages/deployment/src/handler.ts`, `deploymentBinding`): its operation
  depends on its params, so the registration declares a **resolver** over the stage context instead of a
  fixed resource. It derives `request_deploy` — or `request_rollback` when the params carry `rollbackOf` —
  on `deployment:<projectId>:<environment>` from the stage's own `projectId`/`environment`, and answers
  `undefined` (a refusal) when the target is malformed or names an environment this package does not know.
  A stage labelled `read`, or one naming another project's or environment's target, is `denied` before the
  effect claim and before `DeploymentService` is reached. **The service is still the authority** for the
  real `deploy`/`rollback`: policy on the concrete operation from trusted state, the configured environment
  authority, a fingerprint-bearing approval and a re-check immediately before the provider call — all
  unchanged by this pass;
- a generic `sandboxHandler` **requires** `sandbox_exec` on an operator-declared `authorization.resource`
  (`SandboxStageConfig`), and refuses at construction when the resource is absent or empty, so an unbound
  sandbox registration is no longer buildable;
- **every `WORKER_HANDLERS` module handler** must declare `requiredAuthorization` (a binding or a resolver)
  **or** `readOnly: true`. `loadStageHandlers` refuses the module at boot otherwise, naming the handler and
  the reason. The worker's own registrations do not pass through that loader and are unchanged;
- **mesh dispatch** (a stage carrying `capability` selects no local handler, so there is no handler to
  bind): the authority is the resolved agent's **skill declaration** (`AgentSkill.authorization`).
  `RunExecutor` reads it through `MeshOrchestrator.requiredAuthorization` and denies a stage whose
  action/resource differs from it, or whose card declares none, **before** policy, approval and the
  effect claim; `AgentMesh.dispatch` then authorizes the card's operation itself
  (`AgentMeshOptions.authorize`, a required dependency) and refuses a missing, empty or forged binding
  on its own boundary too (`evidence/mesh-abort-2026-11-01/`). The roster's bindings ship in
  `packages/agent-runtime/src/cards.ts`.

**Still unbound — named, not guessed:**

1. **A custom mesh port that omits `requiredAuthorization`.** The runtime port member is optional so an
   existing custom mesh compiles, and that absence is **not** a bypass: a port that cannot report a
   stage's declared binding denies every mesh stage, so the wire is fail-closed rather than
   caller-labelled. Closing it for a deployment that supplies its own mesh means implementing one lookup
   and declaring one binding per card skill — the same two lines the shipped mesh uses.

**Compatibility breaks, both fail-closed and deliberate.** (1) A `WORKER_HANDLERS` module handler that
declares neither a binding nor `readOnly: true` no longer loads: the worker refuses the module at boot and
names the handler, so an existing operator module has to say what it does. (2) The deployment stage's
resource label is now `deployment:<projectId>:<environment>` instead of
`deployment:<projectId>/<environment>/<service>`, derived by one function (`releaseRequestResource`) that
both the registration and the release producer use, so the producer and the binding cannot drift; a
hand-written release request still carrying the old label is now `denied`. The only in-repo producer
(`apps/worker/src/release.ts`) was updated in the same pass.

**Internal effect seams** are separately checked where the effect happens: model completion `model_call`,
workspace write `write`, sandbox command `sandbox_exec`, web/registry egress `egress`, knowledge write
`write`. Two built-in seams had no check and now do: the agent path's rejected-revision knowledge write
(`packages/runtime/src/agent-path.ts`, `recordFailure` — advisory, so a refusal skips the write and never
changes the verdict) and the release registry push (`apps/worker/src/release.ts`, authorized as `egress`
on the repository's registry host before the build). **A custom port can still ignore an optional guard**:
the per-provider-attempt callback, the acceptance per-case callback and the research request guard are
optional hooks that a substituted implementation may not consult. **An internal `require_approval` is now
satisfied by the stage approval that named that action, and by nothing else** — and the stage boundary asks
about the actions a handler declares before it runs, so an allowed `read` stage is no longer a silent grant
for its body's effects. See the closed blocker below.

**Project identity stays bounded.** A handler may declare the param that carries the run's project
(`StageHandler.requiredProjectParam`, the built-in agent and research stages declare `projectId`), and the
executor denies a stage whose supplied project differs from the run's product. Separately, the worker
supplies `runProductOf`, so a queued request whose `productId` disagrees with the product on its own run
row fails with `run.scope_mismatch` before any stage. Both compare two records of a **caller-supplied**
claim: there is no authentication and no per-product authorization behind them.

**The internal-approval blocker is closed, with its bound.** It was: an internal `authorize` returning
`require_approval` failed the stage, so under `POLICY_APPROVAL_THRESHOLD` or human-only mode the stage was
approved and its internal checks still saw an unapproved operation, and the agent and research paths could
not run at all. Routing each internal hold to the inbox was rejected (one approval per file write, per model
attempt and per egress host, each holding the queue lock for `APPROVAL_TIMEOUT_MS` while the executor already
holds the effect claim, and a console with no operation vocabulary for an internal call). The bounded option
was taken instead (`evidence/internal-approvals-2026-11-01/`):

- `StageHandler.internalActions` is a **trusted registration declaration** of the policy actions the body
  performs. The built-ins declare exactly what they can do — agent `plan` `model_call`/`write`/`sandbox_exec`,
  `code` those plus `egress`, `test` `sandbox_exec`/`egress`, `review` `model_call`; research `collect`
  `web_fetch`, `normalize` `model_call`/`web_fetch`, `score` those plus `write`, `specify`
  `model_call`/`web_fetch`, `scope` none. A caller cannot widen it: it is read from the handler, never from
  the run request.
- The **one** stage approval now names those actions in the same question, under the same gate key and with
  the same stage operation, de-duplicated and sorted so a redelivery resumes the same row. On `approved`, and
  only after the stage re-authorizes to `allow`, the executor sets the attempt's
  `StageContext.approvedActions`.
- `coveredByStageApproval` turns an internal `require_approval` into `allow` **only** for an action in that
  set, with a reason naming the stage approval. `deny` — kill switch, unsubstantiated trust, breaker,
  allowlist, budget — is returned untouched; an action outside the set stays a gate; a handler that declares
  nothing (every custom handler, module handler and mesh dispatch) behaves exactly as before.
- **The stage boundary asks about the declaration too.** A stage the policy *allows* is not yet a decision
  about its body's effects, so when a stage is allowed and its handler declares actions, the executor
  authorizes each declared action once at the boundary (`RunExecutor`, the probe before the effect claim):
  same actor and context, the stage's own resource. A `deny` decides the stage **before** the claim and the
  body — no approval is raised for a refusal; a `require_approval` becomes that same single stage question,
  so one answer covers the stage and the effects it performs; `allow` changes nothing. Nothing is probed when
  the stage is already held or denied, and the probe claims no effect, runs no handler and sets no
  `approvedActions`. The worker's registration forwards each stage's declaration from
  `AGENT_PATH_INTERNAL_ACTIONS` for the same reason it derives the binding from `AGENT_PATH_STAGE_SPECS`: a
  wrapper that dropped it would ask nothing and cover nothing, in the worker only.

**Bound, stated plainly.** One stage **attempt's** approval covers the declared actions of that attempt, by
**action name** — not per resource, not per call. It is not a per-operation approval, not a lease, and not a
grant that survives the stage: the set lives on one context object and is built only from an approval. A
stage that declares nothing still carries no set and its internal holds still fail the stage. With
`POLICY_APPROVAL_THRESHOLD=write` the built-in paths now run end to end for their **declared** actions: agent
`plan`/`review` and research `normalize`/`score`/`specify` are `read`/`generate` and are allowed outright,
and the boundary raises the one question about the `model_call` (and, where declared, `web_fetch`/`write`)
they perform; `code`/`test` and research `collect` are gated by their own labels and covered the same way.
Three bounds remain, and they are the ones this design cannot cross:

- It is **by action, not by resource or call**. An approval for `write` covers every workspace path and
  knowledge scope that stage writes; a per-host or per-path engine is outside it.
- A probe asks about a declared action on the **stage's** resource, so a **custom policy that gates by the
  resource of the individual call** can still hold a call inside the body. The internal seam checks the real
  resource, so that call fails the stage — after the claim, which is the class of failure this bounds rather
  than removes.
- A declaration is a claim about the whole body, so an action the handler *can* perform is probed even when
  this attempt's params mean it would not: a policy that denies `egress` now denies the agent path's `code`
  stage even with no install configured, where before the stage ran and never asked. That is fail-closed and
  deliberate, and it is why `internalActions` has to be the actions the body can really perform.

**Tests** (fakes only, no spend; `evidence/internal-approvals-2026-11-01/`): one approval naming the declared
actions and covering three internal checks; an undeclared action still held; a denial making no internal
call; a kill switch engaged after the approval still denying; a handler that declares nothing unchanged; and,
for the boundary probe, a `read` stage that asks once and then runs its internal `model_call`, the same stage
denied by the operator (no body, no claim), a probe `deny` (no approval, no claim), a probe `allow`
(unchanged), an already-held stage probed once and not twice, and each stage of a run asking for itself.
The agent path's model/install/egress seams and the research fetch/knowledge-write seams are covered in the
same directions, plus the research `normalize` stage running end to end under a `write` threshold. Two
mutations, each restored and re-run green: with the stage-approval wrapper neutralised 11 of them fail (7 in
`packages/runtime`, 4 in the worker's research suite); with the boundary probe disabled 10 fail (4 in
`packages/runtime`, 6 across the worker's research and agent-path suites). Logs:
`evidence/internal-approvals-2026-11-01/`.

**Next:** (1) close the custom-mesh-port gap by implementing `requiredAuthorization` in any deployment's own
mesh (one lookup, one binding per card skill); (2) decide the remaining internal-approval bound — a
per-operation inbox with a console vocabulary and a lease is what per-resource, per-call coverage would need;
(3) authenticated project ownership. The registration-time gaps this entry opened are closed; what a handler
*does* with its authority, and authenticated project ownership, remain separate — see FA-014, FA-031 and the
project-identity paragraph.

## FA-011 — HIGH: overlapping snapshot paths can delete the source tree

**Confirmed with disposable fixtures; fixed for non-concurrent path changes.** `packages/sandbox/src/workspace.ts` checked only whether the snapshot and workspace paths were identical. When the destination was an ancestor of the source, its recursive cleanup deleted the source before attempting the copy; when the source contained the destination, cleanup could delete a subtree from the source. At `369c6ad`, two regression cases failed because the fixture files disappeared. Both snapshot and restore now reject overlapping canonical paths before any deletion, including paths hidden by an in-root directory link. A sibling-prefix case and an absent nested destination are also covered. Offline sandbox tests, build/typecheck and Docker integration passed; see `PROGRESS.md`. **Residual risk:** filesystem path checks and the subsequent recursive delete are not an atomic operation; another actor able to replace path components concurrently may create a time-of-check/time-of-use race. The normal agent path uses separate sibling directories, so the demonstrated deletion required an overlapping configuration or caller; no external compromise has been demonstrated. Commit reference: see Git history.

## FA-010 — HIGH: a rejected terminal update still produced a success event

**Confirmed and fixed; broader ownership limitations remain.** `PostgresRunStore.finish` and its in-memory equivalent previously ignored a guarded update that matched no row, so `RunExecutor` could emit a `run.finished` success and return success after another actor had already finalized the run. The pre-fix runtime regression deliberately finalized a run during its handler and observed a success result instead of rejection. Both stores now reject a missing or already-terminal update; the executor therefore cannot emit a contradictory success event after that rejected update. A fake-pool unit test and a PostgreSQL integration test cover row-count behavior, and an isolated PostgreSQL/Redis concurrency test checks the persisted outcome and absence of `run.finished`. A rejected later finish surfaces as a queue failure even if the external effect completed; investigate it rather than assuming rollback. See FA-001 for the distinct recovery limitation. Commit reference: see Git history.

## FA-009 — HIGH: timeout returned before sandbox container cleanup

**Confirmed with Docker and repaired for the observed race.** `packages/sandbox/src/runner.ts` killed the Docker CLI on timeout and launched `docker rm -f` without waiting. The new bounded integration test observed that the supposedly timed-out container still existed when `run()` returned. The runner now waits for removal, accepts an already-absent container, and rejects on cleanup failure or after a 15-second cleanup deadline. A fake-process test checks that a failed removal rejects. Docker regression and full sandbox suite pass; see `PROGRESS.md`. **Remaining risks:** a daemon failure or cleanup deadline leaves container state unknown; a create/remove race during Docker startup and termination of external processes are not fully proven. A cleanup rejection must not be interpreted as confirmed termination. Commit reference: see Git history.

## FA-008 — HIGH: duplicate attempt prematurely finalized a live run

**Confirmed and repaired for a contended effect; broader run ownership remains open.** In `packages/runtime/src/executor.ts`, a second attempt encountering an existing unapplied effect claim recorded `unresolved` as the run's first terminal verdict. The live owner could later complete successfully, but the guarded Postgres update retained `unresolved`; the owner also emitted a conflicting success event. The pre-fix deterministic PostgreSQL test `apps/worker/src/concurrency.integration.test.ts` held the owner inside its handler and failed because the stored run was `unresolved` rather than `running`. The fix records a deferred attempt and leaves the run open for the owner or later investigation; errors recording that observation also cannot close the run. The test now passes and confirms the owner can persist `succeeded`. A genuinely abandoned claim remains `running` and is flagged for investigation (FA-001). This is not a lease or global exclusion: other stage interleavings, stale workers and retries still need investigation. Commit reference: see Git history.

## FA-007 — HIGH: status lookup could turn a database outage into false success

**Confirmed with simulated BullMQ; repaired locally, Redis integration NOT RUN.** In `packages/workflow/src/index.ts`, a configured `resolveRunStatus` previously swallowed errors and fell back to BullMQ delivery status; a completed job was mapped to `succeeded` even when the authoritative outcome was unavailable. A missing run row also fell back. Before the fix, `packages/workflow/src/status.test.ts` showed both cases returning `succeeded` when the fake queue reported completion. The engine now fails closed with a sanitized unavailable error on resolver failure and a not-found error when the authoritative row is absent. A persisted `failed` verdict remains authoritative. Workflow build/typecheck and unit tests pass (15 passed, 6 Redis tests skipped); see progress for commands. **Residual limitation:** with no resolver configured the method still reports queue delivery state, not a task verdict, for compatibility; callers must not treat it as proof of task success. The service-backed test and consumer behavior remain unverified. Commit reference: see Git history.

## FA-006 — HIGH: terminal run redelivery could execute new effects

**Confirmed and repaired locally; PostgreSQL integration NOT RUN.** `packages/memory/src/run-store.ts` previously ignored whether the guarded `start` update matched a row, and `InMemoryRunStore.start` likewise returned success for a terminal run. The executor therefore continued to authorize and execute a stage even though its run had already reached a terminal state. A new test with a failed run and an unclaimed stage failed before the fix: the stage ran and returned success. Both stores now reject the start, preventing the executor from reaching the stage. Missing Postgres records also fail closed. Test: `packages/runtime/src/idempotency.test.ts`; Postgres-specific row-count behavior is unit-tested with a fake pool in `packages/memory/src/run-store.test.ts`, with a real Postgres case added but skipped pending isolated services. Runtime/worker build, typecheck and offline tests passed (163/3 skipped and 121/16 skipped); memory typecheck and tests passed (72/38 skipped). See progress for commands. **Residual risk:** this does not prevent simultaneous attempts that both begin while status is running, nor fix FA-001; a terminal redelivery is rejected as a failed queue delivery rather than acknowledged as an idempotent no-op. Review producer paths and real Redis retry behavior. Commit reference: see Git history.

## FA-001 — HIGH: age-only reconciliation could terminalize live work; recovery remains incomplete

**Status:** confirmed by a simulated store; unsafe automatic terminalization replaced by reporting, with live-worker regression passed. **Confidence:** high for the observed behavior and mitigation; automatic recovery remains incomplete.

The previous `packages/memory/src/reconcile.ts` used request age as proof of job or worker death and wrote `unresolved` for old pending and running records. A deterministic pre-fix test observed both updates. This could close a live run while it was executing. The sweep now reports a stale observation without changing run state. The scheduled worker records `run.reconciliation_suspected` in the run's event timeline, after a transactional status/age recheck; concurrent sweepers are throttled to one notice per run per hour. An isolated PostgreSQL/Redis test holds a real executor inside a stage, sweeps its aged run, verifies it remains running, then lets it finish successfully. A second PostgreSQL test checks concurrent notice deduplication. **Residual:** a genuinely abandoned run remains pending or running until investigated, and no operator recovery workflow or lease/fencing protocol establishes worker death. This deliberately trades automatic terminalization for truthful state and is not a complete recovery solution. Queue lookup alone would still race with dispatch and cannot fence stale workers. Commit reference: see Git history.

**Real worker-crash follow-up:** an isolated test terminated a separate BullMQ worker process using the built application processor while it held a claimed fake effect. After normal lock expiry, a replacement worker received the stalled job and did not repeat the effect. PostgreSQL retained `running`, while events recorded `stage.effect_stalled` and `run.deferred`; the resolver-free queue engine reported delivery as `succeeded`. The API and orchestrator entry points configure an authoritative status resolver, but the abandoned run still needs investigation and is not automatically resumed or finalized. No real external effect was exercised. See `PROGRESS.md` for the commands, duration and specific run evidence.

## FA-002 — HIGH: concurrent submissions with the same ID

Previously `apps/api/src/app.ts` performed a separate read before submission, while `packages/memory/src/run-store.ts` silently ignored a conflicting insert. Concurrent requests could pass the read and both be accepted despite only one run ID. A dispatch regression using a simulated intent store failed on the original code: a duplicate request was enqueued. The fix uses `requestNew`, an atomic `INSERT ... ON CONFLICT DO NOTHING` whose row count determines ownership; the API returns HTTP 409 to the loser. In-memory API and producer tests, a fake-pool test, and a concurrent test against isolated PostgreSQL passed. Pending request retention and safe internal resubmission are covered separately by FA-003. Commit reference: see Git history.

## FA-003 — HIGH: pending requests could be lost between persistence and enqueueing

**Confirmed; targeted correction verified.** At `c5d519c`, an integration test using isolated PostgreSQL and an injected queue insertion failure observed a pending run with no retained request. The producer reserved the ID before enqueueing; a crash or queue error in between left nothing from which to recreate the job. Expected: an accepted request remains available for safe retry. Actual: a pending ID remained but the request was lost. Confidence is high for that window; no real process was killed during the pre-fix reproduction.

**Correction:** `apps/orchestrator/src/index.ts` and the worker's internal submitter persist the request snapshot, intended queue and retry options with the run in one insert; `apps/worker/src/pending-dispatch.ts` submits bounded batches by stable job ID and retains pending data until the worker starts. Identical internal retries for the same queue use a retained fingerprint; changed payloads and queues fail closed. The public API still rejects duplicate IDs. API 202 now confirms recording, not enqueueing. Migration `0018_pending_dispatch` leaves historical rows untouched.

**Evidence:** isolated PostgreSQL/Redis integration tests cover a simulated lost enqueue acknowledgment after real queue insertion, duplicate submissions, queue scoping, original retry settings and worker startup. A separate real HTTP outage experiment accepted a request with Redis unavailable, started a fresh isolated Redis and worker, and observed a successful fixture-handler run with recorded events. The API-to-worker smoke also passed with a no-model fixture. Commands and results are in `PROGRESS.md`. No real model, sandbox or irreversible effect was used in these tests. Commit reference: see Git history.

**Residual risks:** historical pending rows lack recoverable payloads; requests already started are cleared and cannot be automatically resumed from this mechanism. A retained failed job with the same ID can leave a run pending. Redis producer connection/shutdown can wait while unavailable; the retry dispatcher is bounded in batch size but a queue call is not proven time-bounded. Job-ID deduplication applies only while Redis retains the job and does not prove exactly-once effects, worker fencing or safe crash recovery. The request can contain sensitive task data and is stored in PostgreSQL until start; a fingerprint and queue name remain afterward. Internal equality compares exact JSON serialization, so a different property order can fail closed. Changes to these boundaries need service-backed regressions.

## FA-004 — HIGH risk: no demonstrated cancellation path

The persisted statuses in `packages/memory/src/run-store.ts:9` do not include cancelled; initial search found no run-cancel route or executor cancellation propagation. Full audit and live cancellation test NOT RUN. Do not claim cancellation is supported.

## FA-005 — MEDIUM: startup documentation disagrees with package engine

`README.md` Getting started said Node >=20 while root `package.json` requires Node `^22.22.2 || >=24.15.0`. Corrected the README to match the engine and pinned package-manager version. `node scripts/verify-docs.mjs`: PASS, exit 0; this checks code-owned documentation claims, not installation on every supported Node version. Commit reference: see Git history.

Historical benchmark results in `docs/EVALUATION-BENCHMARK.md:1200` report both preregistered superiority criteria NOT MET; they have not been independently reproduced in this audit.

## FA-025 — HIGH: missing successful-response usage was recorded as zero

**Confirmed and mitigated for the OpenAI-compatible adapter.** At `9349d63`, offline normal-response tests with null or incomplete usage and a streaming test with no usage all failed: the gateway accepted the response, and the normal path returned zero cost and zero tokens for missing usage. Expected: unknown usage must not be presented as reported zero. Actual: a provider could have processed and billed the request while the ledger and reservations treated it as free. Root cause: `packages/model-gateway/src/adapters/openai.ts` substituted zero when parsing yielded no usage. No actual provider billing was measured in this reproduction.

The adapter now rejects success responses and completed streams without both valid nonnegative integer token counts; the gateway's existing unknown-usage path retains configured reservations and records uncertainty. Explicitly reported zero remains distinguishable from absent usage. The offline suite covers null, partial, negative and fractional normal usage and a missing-usage stream. Commands and results are in `PROGRESS.md`; commit reference: see Git history.

**Limitations:** providers omitting usage can no longer successfully complete through this adapter; an already-streamed partial answer cannot be retracted. The check trusts reported counts and does not establish billing accuracy. A later configured fallback may still execute; process-local holds and benchmark reporting limitations remain under FA-024. Other adapters have not been established to enforce the same invariant.

**Anthropic follow-up:** at `76e65ea`, four offline regressions showed that the Anthropic adapter also accepted null, incomplete or negative response usage and a stream without final output usage. It now requires valid input and output counts for a completed response; streaming requires an input count at message start and a cumulative output count in a later message delta. A dropped or errored stream is recorded as unknown even if an intermediate cumulative count arrived, because later work may not be observed. Explicit zero counts remain valid. Existing tests that treated an initial stream count as the complete failed-call charge were corrected to require unknown-usage reservations. The full offline gateway suite and targeted follow-ups pass as recorded in `PROGRESS.md`. This is not a live Anthropic verification, a provider-invoice check, or proof that all provider-specific usage components are priced correctly. A valid provider that omits final usage now fails explicitly; streamed text may already have been delivered. Commit reference: see Git history.

## FA-028 — HIGH: benchmark reports omitted unknown provider attempts

**Confirmed; task and aggregate reporting corrected, pass budget remains open.** At `8235ede`, a fake provider error with no usage produced an unknown-attempt entry in the gateway ledger but no such entry in the benchmark task record. A separate metric regression with an unknown attempt still returned numeric token and cost totals. After those paths were corrected, a repeat-summary test showed that the reporter dropped an incomplete repeat and returned the remaining repeat's cost as the mean. No real provider or charge was involved.

New live task records now copy the unknown-attempt details alongside the known-only token and cost subtotal. Aggregates return null with a reason for token total, cost total and cost per success when any selected attempt has unknown usage; older live records lacking this accounting marker are treated as incomplete. Repeat means and ranges also become null when an incomplete repeat would otherwise be omitted. Offline fixture tests and commands are recorded in `PROGRESS.md`; commit reference: see Git history.

**Residual:** the numeric task subtotal must not be read as a complete bill, estimates are not charges, and custom providers could report inaccurate usage. The benchmark pass ledger, calibration, capstone and learning paths do not yet reliably carry uncertainty across restarts or runs. A crash before a task record and concurrent updates can still lose spend. Live evaluation remains blocked under FA-024; the reporting fix is not a hard spending limit.

## FA-029 — HIGH: agent code stage could enter under a forged read action

**Confirmed with fake model; worker registration corrected.** At `b521965`, `apps/worker/src/agent-path.ts` registered agent handlers without binding the caller's action and resource to their canonical specifications. A request naming `code` as `read` passed the outer read-only policy. An offline regression observed one fake model call and a `failed` stage, rather than a denial before the model; the inner workspace-write policy later refused the generated change. This did not establish an unauthorized real model call or file write. Confidence is high for the reproduced execution path.

Each worker agent-path registration now derives its required action and resource from `AGENT_PATH_STAGE_SPECS`; the executor's existing binding check denies mismatches before invoking the handler. A missing canonical entry fails worker registration. Offline tests cover the forged code action, altered plan/test/review authorities, an allowed plan and an approval-held code stage. A real worker with isolated PostgreSQL and Redis stored a failed run with a `stage.denied` event and made no fake model call or workspace directory. Commands and counts are in `PROGRESS.md`; commit reference: see Git history.

**Residual:** existing requests using noncanonical stage actions or resources are now denied; callers must use the published stage specifications. The canonical plan and review actions remain `read`; the separate agent-path model-call guard and its limits are described in FA-031. Inner effect checks, custom handlers, a custom mesh port, approval resumption and real-provider behavior are not comprehensively verified by this fix. See FA-013.

## FA-030 — HIGH: research model calls bypassed the model-call policy

**Confirmed with fake ports; research path corrected.** At `ebbf260`, `apps/worker/src/research-path.ts` passed its model directly to extraction, clustering and specification drafting. In an offline `normalize` regression, policy allowed `read` and `web_fetch` but denied `model_call`; the stage nonetheless made two fake model calls and succeeded. The expected behavior was no model invocation and an explicit refusal. No real provider call or charge occurred in this reproduction.

Each research model completion is now authorized as `model_call` on `model:research` before invocation, with the supplied project ID included in policy context when present. Policy denials propagate out of extraction and clustering rather than being concealed as source failures or a fallback. Tests exercise no permission, a denial between extraction calls, a denial during grouping or specification drafting, a project kill switch, an approval hold and allowed paths. An isolated PostgreSQL/Redis worker test records a failed stage after a fake fetch and before any fake model call. See `PROGRESS.md` for commands; commit reference: see Git history.

**Residual:** research now requires `model_call` in `POLICY_ALLOWED_ACTIONS`, and callers using the old configuration will see failures. An internal approval requirement is reported as a failed stage and is not routed to the approval inbox. The project ID comes from request parameters and is not proof of project authorization; omission or a forged ID has not been addressed. Agent-path logical model calls are addressed separately in FA-031; other research implementations, internal provider retries, provider-side billing and already-running requests are not secured by this change. A model call allowed before a kill switch may still finish afterward.

## FA-031 — HIGH: agent-path model completions bypassed policy

**Confirmed with fake models; logical completion calls are now checked.** At `e809472`, an offline plan-stage regression allowed `read`, `write` and `sandbox_exec` but omitted `model_call`; the planner fake was still invoked and the stage succeeded. With a repository-rules fixture, both the reviewer and coder fakes were invoked. No real provider call or charge was made. `packages/runtime/src/agent-path.ts` sent requests directly to both model ports without an authorization decision.

The agent path now checks `model_call` for `model:coder` or `model:reviewer` before each of its six logical completion sites. Policy refusals and policy-check errors propagate instead of being treated as advisory rules failures or malformed replies eligible for revision. Model checks include the supplied project ID in policy context. Concurrent QA still runs beside planning, but the plan stage now waits for both to settle, so a QA policy refusal cannot be hidden by a successful plan. The benchmark's reduced path also checks model-call policy before its planner and coder completions. Offline tests and an isolated PostgreSQL/Redis worker test with fake providers pass; see `PROGRESS.md`. Commit reference: see Git history.

**Residual:** existing agent-path configurations must allow `model_call`; approval-held internal calls fail without an approval-inbox handoff. The default gateway now rechecks before attempts as described in FA-033, but custom model ports can ignore the callback. Resource names identify roles, not the exact provider, model or destination. The project ID remains caller supplied and its omission or falsification is not prevented here. The logical-call configuration was rehearsed with real models at `98000b5`, before the FA-033 changes; one small success does not establish reliability or a general security boundary.

## FA-032 — MEDIUM: benchmark policy changes were not reflected in its hash

**Confirmed and corrected for the gated action list.** At `e809472`, the gated benchmark hash depended only on `gate=on`. A fake-executor regression observed the same hash after the gated allowlist changed to include `model_call`. The gated hash now incorporates that allowlist, so new records differ from the prior gate-only value; the ungated hash remains unchanged. A separate fake-executor regression verifies model-call decisions for the reduced baseline. See `PROGRESS.md` and Git history for verification.

**Residual:** this short hash does not cover all policy implementation, prompts, retries or execution settings, and does not establish equivalence to historical experiments. The policy check and QA timing changes make new runs methodologically distinct. No held-out task was used for tuning or live evaluation in this change.

## FA-026 — HIGH: system message omitted from budget estimate

**Confirmed and locally corrected.** At `a0c97d9`, a 4,000-character system message did not change `estimateTokens` in `packages/model-gateway/src/gateway.ts`, despite being sent to providers. A targeted offline regression observed 18 estimated tokens where the same existing heuristic would estimate 1,018. This could approve a request with substantially less reserved headroom than intended; no provider charge was measured. The estimate now includes both prompt and system message, and the offline gateway suite passes. See `PROGRESS.md` and Git history for command, test result and commit. **Residual:** this remains a capped character heuristic, not a guaranteed upper bound on usage or cost, and reservations remain process-local. Higher reservations can reject calls that previously proceeded.

## FA-027 — HIGH: corrupt benchmark pass ledger reset recorded spending

**Confirmed and locally corrected for existing invalid files.** At `76e65ea`, `benchmark/src/pass-budget.ts` returned an empty ledger for malformed JSON, invalid field values or read errors. The live CLI reads this ledger before its spending preflight. An offline test with a corrupt file and another with negative/invalid fields both failed when they expected refusal; the old behavior supplied zero prior spend. No real provider was called. Confidence is high for invalid existing ledgers. The parser now fails closed and preserves the original file; an absent file still initializes an empty pass. Targeted tests cover malformed, invalid and unreadable paths and normal round trips. See `PROGRESS.md` and Git history for reproduction and verification.

**Residual:** a deleted or missing ledger is still indistinguishable from a new pass. Updates are non-atomic across processes, a crash before recording can omit spend, and unknown provider usage is not represented (FA-024). Preflight uses estimated caps and cannot guarantee an invoice. Do not run concurrent live passes or rely on this ledger as a hard spending limit. The correction does not resolve the live-benchmark blocker in `05-EVALUATION.md`.

## FA-033 — HIGH: gateway retry could bypass a newly active model kill switch

**Confirmed with a fake provider; default gateway corrected.** At `bc8fa4e`, the worker agent-path regression in `apps/worker/src/agent-path.test.ts` made a fake provider return HTTP 500 and activate the global kill switch. The gateway retried, received a fake success, and the plan stage succeeded. Expected: no later provider attempt after refusal. The targeted test exited 1 before the fix; no real provider was contacted. Confidence is high for the reproduced retry path.

The agent and research model ports now pass a trusted pre-attempt policy check to the default gateway. The gateway invokes it before every normal or streaming provider attempt, outside provider-error retry handling and before reserving budget. A refusal aborts the call rather than falling back. The reduced benchmark path forwards the same check. Exact cache hits still pass the logical-call check. Guarded semantic-cache requests fail explicitly because embedding attempts are not yet guarded. Offline gateway tests cover retries, fallback, streaming, retained unknown-usage reservations and the embedding restriction; agent and research worker tests exercise a changing kill switch. PostgreSQL/Redis worker integration uses fake models and is not proof of a real-provider retry. See `PROGRESS.md` for commands, counts and commit reference.

**Remaining limitations:** this is an opt-in port contract: custom model implementations may ignore the callback, direct gateway callers without it and standalone embeddings are not protected. Role checks do not bind an exact provider, model or destination. A policy change after an attempt starts cannot cancel that in-flight call. Caller-controlled project identity and internal approval handling remain unresolved. Guarded semantic caching is unavailable. The latest real-model rehearsal at `98000b5` predates this change and has not been repeated on the changed code. No exactly-once or hard billing guarantee is implied.

## FA-034 — HIGH: normal live benchmark pass discarded unknown usage

**Confirmed with fake data; the ledger now records intent before spend.** At `e020522`, the pass ledger
stored only known reported spend and run count. An offline regression recorded a fake run with unknown
provider usage and found no uncertainty in the reloaded ledger; the test exited 1. Consequently a later
preflight could treat an incomplete subtotal as complete. No provider call was made.

`benchmark/src/pass-budget.ts` first preserved an explicit uncertainty marker, and the normal live `run`
callback recorded it and stopped before the next task when usage was missing or unknown. All four
live-command preflights refuse a marked ledger and a nonempty legacy ledger with no marker; existing files
are not deleted. Fixture tests cover persistent uncertainty, an invalid marker, legacy data and a runner
that stops after one simulated task. See `PROGRESS.md` for verification and Git history for the commit.

**Then (2026-11-01, uncommitted): two-phase accounting on every live path.** The remaining defect was that
a marker could only be written *after* a flow produced a record: calibration, capstone and `learn` wrote
the ledger once at the end, `learn`'s drafting calls could not report unknown usage at all (`routeModel`
returned only `costUsd`), and a crash, a scorer throw or a second writer could leave spend unrecorded while
the ledger read as complete. The ledger now has an intent phase: `beginPassAttempt` writes a unique id and
the route **before** the call can reach a model, `finalizePassAttempt` closes it with the measured usage or
as unknown, an unfinished intent makes `assertKnownPassUsage` refuse like an unknown-usage marker, updates
are serialized by a lock file and written temp-then-rename, and `benchmark/src/pass-accounting.ts` is the
single recorder that `run`, `calibrate`, `capstone` and `learn` (draft and validation) speak. Inventory,
tests, non-vacuity probes and the remaining gaps are in `evidence/accounting-2026-11-01/`.

**Residual:** a missing/deleted ledger file is still treated as a new pass, a valid marker is not proof of
accurate provider billing, and there is no automatic reconciliation: an unfinished intent has to be settled
by an operator against the provider's records before another live pass. Gateway cost reservations and
unknown-attempt **holds** remain process-local and are lost on restart (FA-024); a custom ledger may omit the
optional `recordUnknown` hook. The product's worker and orchestrator gateways can now record an unknown
attempt durably through the opt-in `unknownUsageSink` (migration `0024_model_unknown_usage`), so an attempt
that reported no usage is visible after a restart — but the record is not a hold and not an invoice, the
benchmark's own pass ledger is a separate artefact, and the gateway's reservations are not re-established at
boot. The lock's staleness rule is a heuristic. No live benchmark was run, so nothing here is evidence
about a real provider's bill, and the live-comparison blocker in `05-EVALUATION.md` stands.

## FA-035 — MEDIUM: research policy error could be reported as successful grouping

**Confirmed with fake policy and model; corrected for the research authorization helper.** At `b292d0a`, `apps/worker/src/research-path.ts` allowed exceptions from its model-call policy check to escape as ordinary errors. The grouping fallback caught the error as a model failure and returned a successful score stage. A fixture reproduced two allowed fake extraction calls followed by a throwing policy check: the stage succeeded instead of failing. No forbidden model call was observed in this reproduction.

The authorization helper now translates a policy-check exception into a failed `StageOutcome`, which is propagated by the existing extraction and grouping handlers. The diagnostic does not expose the underlying policy engine exception. The regression and adjacent fake-model worker suites pass; see `PROGRESS.md` for commands and Git history for the commit.

**Residual:** this does not establish trustworthy project identity, a general policy boundary, approval resumption, or cancellation of in-flight work. Optional research knowledge writes use a separate policy path and were not covered by this repair. This is an offline regression, not a service-backed or live-model failure injection.

## FA-036 — HIGH: research fetches continued after a kill switch changed

**Confirmed with fake web sources; worker collection corrected at the source-attempt boundary.** At `334449d`, the research worker checked all source URLs before beginning collection. An offline fixture enabled a global kill switch after the first source was fetched; the second fake source was still fetched and the stage succeeded. Expected: no second fetch and an explicit failure. No real web request was sent. Confidence is high for the reproduced source-attempt race.

The research pipeline now provides a trusted pre-fetch hook outside its network-error retry catch, and the worker uses it to authorize each source attempt, including retries, immediately before calling its fetcher. The supplied project ID is included in the policy context. A refusal fails the stage instead of being treated as a source failure. Fixture tests cover a switch after the first source, a switch after a failed attempt and a supplied project-scoped switch. Existing ordinary fetch retry tests still pass. Commands and counts are in `PROGRESS.md`; see Git history for the commit.

**Residual:** this protects the worker's configured pipeline, not arbitrary callers that omit the hook. Redirect and robots checks in the configured HTTP fetcher are addressed separately in FA-037. A fetch already in progress is not cancelled. Project identity is supplied in request parameters and remains untrusted; it can be omitted or forged. No real network, service-backed or concurrent policy-update test was performed.

## FA-037 — HIGH: research redirects bypassed host policy

**Confirmed using the real fetcher with injected fake DNS and HTTP; targeted correction verified.** At `d4045a4`, an approved source redirected to `other.example`, which the fake policy denied. The worker checked the original URL but `HttpSourceFetcher` followed the redirect internally. An offline test observed the fake HTTP transport receive a third request to the denied host; expected: no such request and a failed stage. No real DNS or network request was made.

The source-attempt guard now travels with the request through the worker wrapper, `PoliteFetcher`, and `HttpSourceFetcher`. The HTTP fetcher checks each URL before DNS and again after DNS before HTTP, including robots requests and redirect hops. A refused check escapes ordinary network retry handling; the pipeline also rejects a result if a faulty adapter swallowed a callback refusal. A rejected robots request is not cached permanently. Regression fixtures cover the denied redirect, a switch after robots, a switch during fake DNS, a swallowed guard refusal and subsequent robots-cache recovery. See `PROGRESS.md` for commands and Git history for the commit.

**Residual:** this is an opt-in port contract. Custom fetchers can ignore the callback or perform an effect after swallowing a refusal, and direct pipeline callers may omit the guard. Already-started DNS or HTTP requests cannot be revoked. URL/DNS validation remains subject to the documented DNS-rebinding race between validation and connection. Project identity remains caller supplied. No real-network, database-backed or concurrent kill-switch experiment was run.

## FA-038 — HIGH: inner worker effects could use a different project from the run

**Confirmed with fake ports; run/stage consistency enforced for agent and research handlers.** At `e8f42cb`, `RunExecutor` authorized a stage using the request's `productId`, but supplied only stage parameters to the handler. Research and agent handlers took their inner policy scope from `params.projectId`. In a fixture, a run declared product A and a research stage declared B; after the first fake fetch activated A's kill switch, the second fetch still happened and the stage succeeded. A separate agent fixture with A/B made a fake model call and succeeded. No real web or model call occurred.

The executor now supplies the request's product ID in `StageContext`. Agent and research handlers reject a conflicting stage project before their work and use the run product for their inner scope when the stage omits it. Tests cover both conflicts and inheritance, with a real isolated PostgreSQL/Redis worker persisting a failed agent run without invoking its fake model. The first agent correction threw a generic error and produced `unresolved`; changing it to a known failed stage corrected the status. See `PROGRESS.md` for verification and Git history for the commit.

**Residual:** the request's product ID is still caller supplied and is not verified against an authenticated project membership or a separately loaded authoritative run record. If it is omitted, stage parameters establish a process-local scope as described in FA-040; restart and cache eviction remain unresolved. Other handlers and mesh dispatch have not been made consistent. Agent inner checks now include the project on additional actions as described in FA-039. No live-provider test demonstrates this change.

## FA-039 — HIGH: project kill switch did not cover agent writes and sandbox checks

**Confirmed using fake workspace and sandbox ports; agent-path authorization corrected.** At `973783f`, `packages/runtime/src/agent-path.ts` included the supplied project in policy context only for `model_call`. In separate offline regressions, a product switch activated after a fake model call but the generated file was still written, and a switch activated after a fake build check but the acceptance port was still invoked and the stage succeeded. No real file or container was affected by those fixtures.

Every call through the agent-path authorization helper now includes its supplied project, including write, sandbox and network actions. Targeted tests cover a prevented fake write and acceptance call. An isolated PostgreSQL/Redis worker regression shows the acceptance case persisted as failed with no fake acceptance invocation. Commands and counts are in `PROGRESS.md`; see Git history for the commit.

**Residual:** project IDs remain caller supplied and can be omitted; the check is not authentication or full cross-project isolation. Already-running effects cannot be cancelled by a later switch. Checks outside this helper, alternate handlers, actual Docker termination and concurrent policy-update timing remain unverified. The service-backed test used fake sandbox and acceptance ports.

## FA-040 — HIGH: unscoped runs could change project between cached stages

**Confirmed with fake ports; process-local sessions now bind their initial scope.** At `132723c`, when the run-level product was absent, the agent and research handlers accepted different `params.projectId` values on later stages. An offline agent fixture with a plan in A and code stage in B returned success for both; a research fixture likewise collected in A and scored in B. This allowed later stage metadata to disagree with the scope of cached work. No real model or web service was called.

Each cached agent or research session now retains its first effective project, rejects a later explicit conflicting scope and reuses the established scope when a later stage omits it. Agent scope is removed when its cached path is evicted. Worker fixtures test conflict and inheritance; an isolated PostgreSQL/Redis worker test persisted failure before the second fake model call and produced no fake code file. See `PROGRESS.md` and Git history for verification and commit.

**Residual:** the scope is process-local and is lost on worker restart or agent cache eviction; it is not durable run ownership, authentication, cross-project isolation or fencing. A first omitted scope is still allowed and blocks adding one later only while the session exists. Multiple workers may hold independent sessions, and other handlers are not covered. No real-model run verifies this change.

## FA-041 — HIGH: replayed agent stages could continue without their session

**Confirmed with a simulated replay; loss of session now stops the affected agent path.** At `61998b2`, a fixture marked the plan effect applied, constructed fresh agent handlers without the plan's in-memory session, and redelivered a request containing plan and code. The executor skipped the applied plan, then the fresh code handler invoked its fake model with an empty session and both stages reported success. No real model or workspace was affected. This models an already-recorded stage with a lost worker session; no process was killed in the reproduction.

The executor supplies earlier replayed stage keys in the trusted stage context. Agent handlers record successful stages in their process-local session and reject continuation as `unresolved` when a replayed agent stage lacks corresponding session state. The guard runs before constructing a new path or invoking its model. Fixture tests cover lost plan, lost code before tests, and a same-worker replay whose session remains available. An isolated PostgreSQL/Redis worker test seeded an applied plan and verified an `unresolved` run, replay and unresolved events, no fake model calls and no workspace creation. See `PROGRESS.md` for commands and Git history for the commit.

**Residual:** this deliberately stops rather than reconstructing state or automatically recovering. It detects replayed stages present in the delivered request; an altered or incomplete request, custom handler, direct handler call or stale independently live worker is outside this guard. The session marker and scope are process-local and eviction also causes a safe stop. This is not a real process-crash test, worker fencing, cancellation or exactly-once effects. Fully replayed runs without a later agent stage and other subsystems require separate analysis.

## FA-042 — HIGH: deployment approval did not bind the release or project

**Confirmed with a simulated provider; approval scope and input snapshot corrected.** At `685e011`, `packages/deployment/src/service.ts:102` named an approval only by operation, service and environment. An offline fixture holding approval for one project and digest requested another project and digest in the same run; the simulated provider was invoked and the service reported success. A separate fixture mutated the caller's release digest while the approval checker was waiting; the simulated provider received the changed digest. No real deployment occurred.

The approval operation now includes a readable project, service, environment, release, artifact, digest, strategy and rollback summary plus a SHA-256 fingerprint over the canonical operation, actor, run, complete target and release metadata, strategy, rollback and trust inputs. The handler and service generate the same string. `deploy` and `rollback` snapshot their nested request data before asynchronous checks so later caller mutation does not change the submitted target or release. Tests cover separately changed project, digest, artifact, source, verification, strategy, actor, run and rollback target, plus mutation and a matching handoff. An isolated PostgreSQL test persisted a blocked changed-digest request and made zero simulated provider calls. See `PROGRESS.md` for commands and Git history for the commit.

**Follow-up 2026-11-01:** the full uncached gate exposed the worker's remediation integration fixture still recording the old plain `rollback web to staging` approval, so the rollback was recommended instead of performed. The fixture now computes `approvalOperation('rollback', …)` for the exact request and passes; this is the binding being enforced, not a relaxation.

**Residual:** previously recorded broad operation strings do not match and require a fresh approval. The fingerprint is a binding mechanism, not a signature or proof that the release was actually built or verified. The visible summary does not show every hashed field; the operator must inspect the deployment record for the remaining provenance and verification details. Approval expiration is not established by this change. A later pre-submission recheck is described in FA-043. No real deployment was made or tested.

## FA-043 — HIGH: deployment authority could change before provider submission

**Confirmed with a simulated provider; pre-submission rechecks added.** At `a222738`, `DeploymentService.perform` checked policy and approval, then awaited preflight and record transitions before calling the provider. Offline tests activated a global kill switch during the transition or revoked approval on a subsequent check; in both cases the simulated provider was called and the deployment reported success. No real deployment occurred.

After the final record transition and immediately before provider submission, the service now refreshes approval, environment authority and provenance trust, then re-evaluates policy. A denial or policy error rejects the operation; an approval requirement blocks it. Tests cover a changed switch, approval, authority, trust, policy error and rollback using simulated providers. An isolated PostgreSQL test persisted a rejected record after a fake switch and observed no simulated provider call. See `PROGRESS.md` for verification and Git history for the commit.

**Residual:** a switch can still change after the final decision or while a provider operation is already in flight; no cancellation or distributed fencing is established. Approval and authority sources can themselves be stale, and expiry behavior is not proven. The `deploying` event is recorded before the final check, so it must not be taken as evidence that a provider was called. No actual deployment or operator UI flow was exercised.

## FA-044 — HIGH: missing effect claim was reported as successful completion

**Confirmed against isolated PostgreSQL; zero-row completion now fails closed.** At `8b162bf`, `PostgresEffectLedger.complete` ignored an update that matched no claim. A controlled fixture released its own claimed row while the fake effect body was running, then returned success. The executor recorded `stage.succeeded` and the run as `succeeded` even though no effect row remained. This deliberately simulates an unsafe concurrent release; it does not establish that normal operation naturally produces that race. No real external effect was performed.

PostgreSQL completion now requires an existing row and preserves the first recorded completion detail; a missing row raises an error, which the executor reports as `unresolved`. The in-memory ledger likewise refuses to invent a completed row for a missing claim. Real PostgreSQL regressions cover the missing-claim run, repeated completion and ordinary ledger behavior; an offline in-memory regression covers the missing claim. See `PROGRESS.md` for commands and Git history for the commit.

**Residual:** no ownership token or fencing was added. A claim that disappeared leaves no durable effect record, so a caller bypassing terminal-run protections could claim it again; an old worker could also complete a newly recreated claim. Already-applied rows still return idempotent completion without proving which worker produced the effect. The controlled release is not a production crash or exactly-once test.

**Update 2026-11-01 — per-attempt owner tokens.** `claim` now records an `owner_token` (migration `0019_effect_claim_owner`), and `complete`/`release` require the matching token, so a stale attempt can no longer complete or delete a claim a later attempt recreated. Historical rows keep a null token and stay stalled; a new attempt cannot complete or release them. This fences **ledger mutations between attempts only**: it is not a lease, does not fence an external side effect that already ran, and provides no automatic recovery. Mixed-version rollout is unsafe because an old worker's completion ignores the token, so old workers must be drained before the new build. See `PROGRESS.md` for the verified commands.

## FA-045 — HIGH: a maintenance sweep could overwrite concurrent feedback

**Confirmed during the full gate; targeted repair verified.** In the uncached service-backed `turbo run test --force` run on the current tree, the memory suite failed at `packages/memory/src/knowledge-scope.integration.test.ts:106`: after `feedback([projectA.id], { success: true })` raised the score to 0.6, the assertion read 0.1. A sibling suite running in parallel called `governor.maintain()`, which read every `knowledge_item` row with `allItems()` and re-saved **all** of them — including this suite's untouched row — writing back the 0.1 snapshot it read before the save and feedback. This is the lost-update residual recorded under FA-015, made observable by two gated suites sharing one database. No external model, network or side effect was involved.

`MemoryGovernor.maintain()` now saves only rows the pure `maintain()` pass actually replaced (merged duplicates or newly stale rows); unchanged rows are not rewritten. A unit regression spies on `saveItem` and requires no save for an untouched row. The full memory suite (24 files, full file parallelism, real PostgreSQL) then passed twice, 125 tests each; the isolated `knowledge-scope` suite also passed.

**Residual:** maintenance still writes the rows it changes, so a concurrent feedback update to a merged or newly stale row can still be lost; the corpus-wide read and the deletion of low-value working rows remain global, so suites sharing one database can still interfere on those rows. A complete fix needs per-item optimistic concurrency or targeted column updates.

**Update 2026-11-01 — targeted column writes (FA-045).** The sweep no longer re-saves a whole row.
`MemoryGovernorStore.applyMaintenance(item)` writes only the columns a sweep derives (`confidence`,
`evidence`, `stale`, `tags`, `failure`, `decision`); `retrieval_score` and `scope` stay with `feedback`,
which owns them. Both stores implement it (`InMemoryKnowledgeStore` merges those columns into the stored
row; `PostgresKnowledgeStore` issues one targeted `UPDATE`, and a row deleted since the read stays
deleted). Two deterministic regressions cover the interleave — feedback landing between the sweep's
corpus read and its write — one in-memory (which failed before the change: the stored score was `0`
instead of `0.6`) and one against PostgreSQL. **Residual:** `evidence` rows are still replaced per
changed row (delete + insert), the corpus-wide read and the global low-value deletion are unchanged, and
this is not per-item optimistic concurrency: two writers of the *same* derived column can still lose
one update.

## FA-046 — HIGH: verify:db reported enabled Redis suites as gated off

**Confirmed from the gate's own output; corrected.** `scripts/verify-db.mjs` passed `REDIS_INTEGRATION=1` only in the child test process's environment, then decided RAN vs GATED OFF against the parent's `process.env`. With `DATABASE_URL` and `REDIS_URL` configured, `breaker.integration.test.ts` and `redis.integration.test.ts` printed `GATED OFF — needs REDIS_INTEGRATION=1` even though the child had it set. Worse, a zero-pass report for those suites entered the `off` set and was skipped by the failure check, so a suite that did not run could not fail the gate — a skip counted as a pass, contrary to M18.

The script now sets `BUILDASAAS_INTEGRATION_TESTS=1` and `REDIS_INTEGRATION=1` on its own process, matching what it already passes to the child. Re-running `verify:db` against the isolated services reported **25 gated suites RAN across 7 packages** and 3 named GATED OFF (two need `SANDBOX_DOCKER=1`, one needs `DEPLOYMENT_DOCKER=1`), exit 0; the breaker and redis suites ran 2 and 5 tests. See `PROGRESS.md`.

**Residual:** the RAN decision still trusts the JSON report's per-file pass count; a suite with zero passes fails only when it is not in the declared-off set. The Docker-gated suites remain unrun here, and the declared-variable mechanism assumes the gate's own environment is the authority.

## FA-047 — HIGH: the acceptance-image fixtures used the retired whole-file coder contract

**Confirmed against the real acceptance image; fixtures updated.** With the image built and `LIVE_ACCEPTANCE_DOCKER=1`, `benchmark/src/acceptance-image.integration.test.ts` failed 3 of 8: the "correct implementation" and adversarial-reference cases scored `false`, and the broken-copy case reported `src/rows.ts exists: change it with "edits", never with whole content`. The suite's deterministic fake coder returned whole-file `files` entries for paths that already exist, while the live executor's coder contract is search/replace (`benchmark/reduced-code-edits@1`), and whole content for an existing path is deliberately rejected.

The fake coder now returns `edits` whose `search` is the snapshot's exact content and whose `replace` is the intended file, and keeps `files` for genuinely new paths. The suite then passed 8/8 in 35.99s against the real `DockerSandboxRunner` and image. One assertion compares file content byte-for-byte; this Windows checkout materializes the fixture as CRLF, so the comparison now normalizes CRLF before comparing.

**Residual:** the suite uses a deterministic fake transport, so it proves the acceptance image, scorer and mount behavior, not a model. The EOL normalization is test-only. The suite remains gated behind `LIVE_ACCEPTANCE_DOCKER=1` and an image that must be built locally.

## FA-048 — HIGH: stalled effects and abandoned runs had no operator recovery path

**Confirmed as an absent capability; path added and tested.** Reconciliation deliberately stopped
terminalizing aged runs (FA-001), so a run whose worker died, and an effect whose claim was never
completed, stayed `pending`/`running` with no supported way to close them. The only explicit verdict
operation was `PostgresRunStore.resolve`, reachable from trusted code only, with no evidence
requirement and no audit record.

`PostgresRunStore` now lists stalled claims (`listStalledEffects`: every `stage_effect` row with
`applied_at IS NULL`, with its owner token) alongside the existing unfinished-run listing, and accepts
two operator writes: `resolveStalled` (a `failed`/`unresolved` verdict under `SELECT … FOR UPDATE`, with
`run.recovery_resolved` appended in the same transaction) and `escalateStalledClaim` (an
`effect.claim_escalated` record for one claim, with the row left untouched). Both require
`evidence.workStopped === true` and a non-empty `evidence.reference`; the wire contract in
`@buildasaas/contracts` makes `workStopped` the literal `true`, and the store re-checks it. `succeeded`
is not an accepted verdict. The API exposes `GET /api/recovery/stalled`,
`POST /api/runs/:id/resolution` and `POST /api/runs/:id/claim-escalation` (`apps/api/src/app.ts`),
acting as the configured operator and appending to the hash-chained log.

Tests: unit (a verdict without the attestation, without a reference, or with a forged `succeeded`, and
an escalation without evidence, all refuse without touching the database; the resolved transaction
clears the dispatch payload and never writes `applied_at`, deletes or re-owns a claim), API route tests
(400/404/409 and the audit payload), and PostgreSQL integration (owned and pre-`0019` unowned claims
listed; resolution leaves both claims unapplied and as owned; a second verdict is `already-terminal`; a
resolved pending run loses its dispatch payload and is no longer dispatchable; a stale owner still
cannot complete or release; escalation leaves the row intact; `PostgresEventLog.verify` stays valid).

**Residual:** this is a record, not a fence. It does not stop a live worker still executing the stage —
that worker's next guarded `run` update fails and it records a deferred delivery, but an effect it has
already started is out of reach. As first shipped, no claim was ever abandoned or re-owned, so a claim
whose effect may have run blocked that effect forever: deliberate, but it also meant an operator
resolution did not by itself make the run re-runnable. The evidence field is an operator attestation the
system does not verify. `/api/recovery/stalled` lists every stalled claim in the database with no
project scoping and no paging beyond `limit`, so a large backlog needs paging.

**Update 2026-11-01 — the claim itself can now be resolved, including a re-arm (readiness gap 2).**
The missing half was a way to act on the evidence: recording a verdict told nobody and closed nothing,
because the claim that blocked the effect was left exactly as it was. `PostgresEffectLedger.resolveClaim`
now accepts one operator attestation per claim and acts on it in a single transaction under `SELECT …
FOR UPDATE`:

- `applied` sets `applied_at` when it is null (the claim is never deleted, and a later attempt reads
  `already-applied`);
- `not-applied` deletes the stalled row **only while `applied_at IS NULL`**, so the next attempt claims
  the effect again with a **new owner token** — a re-arm. A completion that lands first wins, and the
  row is then not deleted;
- no evidence reference, no actor, or an outcome other than those two is refused before a row is read.

The resolution is append-only in `stage_effect_resolution` (migration `0023_effect_claim_resolution`):
key, the operator's `outcome`, what the ledger did (`result`), evidence, actor and time. The table is
needed because a re-arm deletes the claim row — this is the only surviving record that it existed — and
a trigger refuses `UPDATE`/`DELETE`, so a resolution cannot be rewritten. The API exposes
`POST /api/runs/:id/claim-resolution`, which appends `effect.claim_resolved` and, when a row was really
removed, `effect.claim_rearmed`, in the same transaction.

**This is a deliberate override of the claim's at-most-once rule, and it must be read that way.** The
system cannot verify that an effect did not happen. If the attestation is wrong, the next attempt
applies the effect a second time; nothing but the operator's evidence stands between the ledger and a
duplicate. It is therefore one claim at a time, requires a named reference, is never called by
reconciliation or any sweep, and cannot delete an applied row. What the fences still guarantee: a stale
owner cannot complete or release the re-armed claim (its token matches nothing), and the epoch guard on
`stage_effect` is untouched — the operator transaction attests the epoch like every other ledger write,
there is no bypass.

Tests: a PostgreSQL suite (`packages/memory/src/effect-claim-resolution.integration.test.ts`, 10) covers
`applied` (sets `applied_at`, no delete, later claim `already-applied`, both attestations retained),
`not-applied` (row gone, resolution retained, new claim owned by a new token, stale owner refused,
`effect.claim_rearmed` present), the refusals, an applied claim attested as `not-applied` (no delete),
the concurrent case under `FOR UPDATE` in both directions (a completion that lands first is never
deleted; a re-arm that lands first makes the late completion fail), a pre-`0019` unowned row (re-armed,
replacement owned), the epoch guard still enforced, append-only enforcement, and migrating twice as a
no-op. Removing the `applied_at IS NULL` guard fails 2 of the 10; removing the owner filter from
`complete` fails 4, so the assertions are on the protections and not on their own fixtures
(`docs/final-audit/evidence/rearm-2026-11-01/06a-test-can-fail-unapplied-guard-removed.log` and
`docs/final-audit/evidence/rearm-2026-11-01/06b-test-can-fail-owner-token-guard-removed.log`). The API
route has its own tests
(400/401/404/409, `applied` idempotence, re-arm events) and the in-memory ledger has parity tests.

**Residual after the re-arm path:** it is still an attestation the system cannot verify, and it is the
first operation in the product that can produce a duplicate effect by design — the honest summary is
"at-most-once unless an operator overrides it with evidence". A re-arm also does not fence a live
worker: that worker's `complete` will fail (its token or its row is gone), so it records `unresolved`
rather than a false completion, but an effect it already performed in the world is unaffected. Nothing
re-arms a run automatically, and a re-armed claim does not reopen the run's verdict — the operator still
closes the run through `POST /api/runs/:id/resolution`. There is no operator UI for the route, and
`/api/recovery/stalled` still lists every stalled claim without project scoping or paging.

## FA-049 — HIGH: mixed old/new workers were unsafe through `0019_effect_claim_owner`

**Confirmed by construction; boot-time guard added and tested.** `0019` made `complete`/`release` match
`owner_token`, but a pre-`0019` worker ignores the column. Running both generations against one queue
therefore lets an old worker complete or delete a claim a token-aware worker owns, and the recorded
effect then belongs to the wrong attempt. The only mitigation was a note in `docs/DATA-MODEL.md`
telling an operator to drain first, with nothing checking it.

`apps/worker/src/drain.ts` now refuses to start consuming while the queue is not drained: it asks the
queue for live worker connections (`Queue.getWorkers`, which reads the Redis client list, so a killed
worker's registration disappears with its socket) and for `active` jobs (a dead worker's locked job
still counts until the lock expires), and refuses when either is above zero, naming both counts.
`worker_epoch` (migration `0020_worker_epoch`) limits the check to the generation boundary: it is
enforced while the stored epoch differs from the build's `EFFECT_CLAIM_EPOCH`, and the build records
its epoch once the check passes, so a second replica of the same build is not blocked.
`WORKER_DRAIN_CHECK=always` enforces it on every boot; an unknown value is refused. The order (stop old
workers → start the new build → scale out) is documented in `docs/DATA-MODEL.md` §2.1 and
`docs/DEPLOYMENT.md` §8.

Tests: unit (refusal on a live worker, refusal on an active job, pass only at zero, a probe failure
propagates instead of starting unverified, no probe outside the boundary, the epoch is adopted only
after a passing check, `always` re-checks, an unknown mode is refused) and PostgreSQL+Redis integration
(a real connected worker makes the check refuse and stopping it makes it pass; a refused check records
no epoch; `bootstrapWorker` refuses to boot while a live consumer holds the queue, and boots recording
the epoch once it is drained).

**Residual (queue side):** the check sees only what the queue can report. A Redis that does not support
`CLIENT SETNAME` reports no workers, leaving only the `active`-job signal. A job a dead worker still
holds makes the check refuse until its lock expires (expected, and named in the message). The guard does
not make the two generations safe; it refuses to run them together.

### FA-049 residual — a rolled-back writer, closed at the database

The drain check only runs in a build that has one. A rollback to a pre-`0019` build was therefore not
detected: the stored epoch already matched, the check was skipped, and the old writer completed or
deleted a claim a token-aware worker owned. Checking harder in code cannot fix that — the code that needs
the check is the code that does not have it. So the requirement moved into the table.

Migration `0021_stage_effect_epoch_guard` adds `stage_effect_require_epoch()` and a
`BEFORE INSERT OR UPDATE OR DELETE` row trigger on `stage_effect`: any write whose session does not
attest `buildasaas.effect_epoch = 0021_stage_effect_epoch_guard` raises. `PostgresEffectLedger` sets that
setting with `set_config(…, is_local => true)` inside a transaction of its own for every
`claim`/`complete`/`release` — `SET LOCAL`, not `SET`, because the connection returns to the pool and a
session-scoped attestation would be inherited by the next writer and silently disable the guard.
`EFFECT_CLAIM_EPOCH` is now the ledger's `EFFECT_WRITE_EPOCH` rather than a copy of a string, so the
boot-time boundary and the database guard cannot drift apart.

What it establishes: a pre-`0019` build sets nothing, so its INSERT, UPDATE and DELETE raise. Its claim
raises *before* the effect body runs, so the effect is never applied on the strength of a claim it could
not take; a rollback fails closed and loudly instead of silently finishing someone else's claim. Reads
are untouched — historical rows stay readable, and the `owner_token` filter still stops a new attempt from
completing or releasing a pre-`0019` claim.

Tests (`packages/memory/src/effect-epoch-guard.integration.test.ts`, 8 assertions against PostgreSQL,
plus the existing effect-ledger, recovery and reconcile suites): an unattested INSERT is refused and
leaves no row; an unattested UPDATE of a historical claim is refused and leaves `applied_at` null; an
unattested DELETE is refused and leaves the row; a write attesting the *previous* epoch
(`0019_effect_claim_owner`) is refused; the attestation ends with its transaction, so the same session is
still refused after `COMMIT`; the ledger's claim/complete/release work over a single-connection pool and
leave no attestation behind, which is the property that makes the pool safe; historical unowned claims
stay stalled, readable and un-completable; and re-applying the migration twice is a no-op (one trigger,
still enforcing, `runMigrations` reports nothing new). The suite was also run with the trigger dropped —
**6 of 8 fail**, so the assertions are on the guard and not on their own fixtures
(`docs/final-audit/evidence/rollback-interlock-2026-11-01/05-guard-removed-test-can-fail.log`).

**Residual (honest, and unchanged in kind):**

- It is an attestation, not a fence. A writer that deliberately sets `buildasaas.effect_epoch`, or a role
  that owns `stage_effect` and can `DROP TRIGGER`, is not stopped. What it removes is the *unaware* old
  writer — the case FA-049 is about — not a hostile one.
- `TRUNCATE` is not guarded: row triggers do not fire for it. It needs table ownership, the same privilege
  that can drop the trigger, so it is not a weaker hole than the one above.
- Mixed generation is still wrong while it lasts, only differently: an old worker whose claim now raises
  can still write `run` rows, so a run may end `failed`/`unresolved` although its effect was never
  applied. The effect ledger stays correct; the run's verdict does not. Drain before rolling.
- Applying `0021` while old workers are live makes those workers fail on their next effect write. That is
  the intended fail-closed behaviour, and it is why step 1 of `docs/DEPLOYMENT.md` §8 is "stop the old
  workers" — the migration is not a no-downtime change for a mixed fleet.
- One global epoch: the next change to the claim contract needs a new migration and a new
  `EFFECT_WRITE_EPOCH`, not a re-use of this one.
- This is still not external fencing and still not exactly-once. It fences *ledger mutations* between
  builds; an effect body that already ran in the world is unaffected (`docs/final-audit/09-FENCING-TRADEOFFS.md`).

## FA-050 — HIGH: operator reservation transition could lose its audit event

**Confirmed by the pre-fix control flow** in `apps/api/src/app.ts`: settlement/release changed the hold first and appended its event in a separate call. An audit failure or process interruption between them could leave a closed hold with no operator evidence. The previous readiness report and API documentation explicitly disclosed this failure window; it was not reproduced by interrupting a production process.

**Fix:** operator-only `settleWithAudit` / `releaseWithAudit` in `packages/memory/src/reservation-store.ts` update an open row and append its event with `appendChained` in one PostgreSQL transaction; the gateway's separate automatic settlement/release methods are unchanged. An unsuccessful audit rolls back the hold. Concurrent operator decisions permit one transition and one event. API routes supply the audit payload as a builder. The original regression initially failed because the transactional methods did not exist; it did not run the old implementation through the failure window.

**Verification:** isolated PostgreSQL reservation suite 13 passed; API suite with PostgreSQL route integration 53 passed; memory and API typechecks, targeted lint and docs check passed. `PROGRESS.md` records commands and environment. **Residual:** a lost database connection at commit may leave the caller unsure whether the transaction committed; check both hold and event before retrying. Operator attestations are not verified against provider statements. Full-tree verification and a production deployment were not run. Commit reference: see Git history.

## FA-051 — HIGH: control-plane bearer token exposed in event-stream URLs

**Confirmed at base `adc150b`.** The UI's `streamUrl()` placed the operator bearer token in the query string, and the API accepted it for `/api/stream`. Such URLs can be retained in reverse-proxy or server access logs and other URL telemetry; no actual credential leak was demonstrated. The pre-fix API regression `node ../../node_modules/vitest/vitest.mjs run src/app.test.ts -t 'refuses credentials in query strings' --maxWorkers=1 --minWorkers=1` exited 1: the authenticated request reached validation (400), rather than being rejected (401).

**Fix:** the UI streams with `Authorization` and reconnects using `Last-Event-ID`; the API accepts bearer headers only. The parser advances its resume cursor only for complete frames, limits partial line size, retries disconnections, stops on an authorization refusal and cancels a pending read on unmount. This intentionally breaks old clients that used `/api/stream?token=...`; they must switch to a header-capable client. A loopback HTTP test covers the actual API handler and header-based resume; UI streaming and parsing tests use simulated streams.

**Residual:** one long-lived shared operator token remains in browser storage and headers, and XSS, hostile extensions, compromised proxies, unsafe logs of headers, transport security, multi-user identity and external deployment remain outside this fix. A slow or unavailable stream can leave the UI connecting, and very large SSE lines over 2 MiB are refused and retried; that bound is not an end-to-end backpressure guarantee. No real browser or reverse-proxy deployment was tested. See `PROGRESS.md`; commit reference in Git history.

## FA-052 — HIGH: project submission allowlist does not scope existing run reads

**Confirmed at `92364cd` with an in-process API and in-memory fixture.** `API_PROJECT_IDS` is checked at run creation in `apps/api/src/app.ts`, but `GET /api/runs` and `GET /api/runs/:id` return existing runs without checking their `productId`. A fixture run for `foreign-project` was inserted directly into the fake store, and an operator configured with only `owned-project` received HTTP 200 with the foreign project visible from both routes. A separate fake run also accepted `POST /api/runs/foreign-fixture/cancel` with HTTP 202 and recorded a cancellation intent. No real project data was accessed or changed. This contradicts the previous documentation's description of the allowlist as an ownership boundary.

**Partial mitigation, still OPEN:** an explicit `API_ACCESS_SCOPE=project` mode uses the server-configured nonempty `API_PROJECT_IDS` to filter run and approval lists in SQL before pagination and check run reads, events, approvals, cancellation and approval decisions. The decision transaction repeats the project check and locks the matching run row. Unscoped/foreign runs and approvals are hidden with 404, and other controls—including the global stream—are denied by default. Unit fixtures and PostgreSQL temporary-table API tests cover these boundaries. A separate-session PostgreSQL fixture now also verifies that an approval decision waits for a concurrent ownership change and refuses the decision after the row becomes foreign; other ownership races are not established by this test. This mode does not yet support the full control UI, recovery or global administration; the default operator mode remains global and its allowlist restricts submission only.

The API still has a single configured bearer principal per instance, not per-user identity; worker policies, sandboxing, database trust, other data stores, deployment topology and cross-project execution have not been established as tenant-isolated. Do not expose an operator-mode credential to project users or claim general multi-tenant isolation. Full scope needs authorization at the remaining effect and data boundaries, treatment of global and legacy records, and hostile-tenant integration tests. See `PROGRESS.md` and Git history.

## FA-053 — HIGH: capped model cost estimated from a different model's price

**Confirmed at `4ee68d5` using a fake provider, no external call.** With a cost cap on an unknown OpenAI-compatible model and pricing only for a different OpenAI model, `DefaultModelGateway` called the fake transport and returned `costUsd: 0` instead of refusing. Another model's rate is not evidence of an upper bound on this model's price. The new regression failed before the fix because the call resolved. A separate test showed `upperBoundCost` used 2 instead of 9 USD per million when cached-input price 9 exceeded input/output rates 1/2.

**Fix:** a gateway with provider caps requires an exact model pricing entry before an uncached attempt and considers cached-input price in the maximum configured token rate. Focused completion, stream and worker-construction tests use fake providers; the full gateway suite passed. Existing deployments that use capped custom models must configure exact pricing. The configured price and token estimate remain estimates, not proof of the provider's bill; built-in prices may become stale. At this fix's original revision, an uncapped unknown model still reported zero; the later correction is recorded as FA-060. No live provider, database or billing check was run. See `PROGRESS.md`; commit reference in Git history.

## FA-054 — HIGH: a process-local route cap is not a shared multi-worker limit

**Confirmed with two independent in-process gateway instances and a fake transport.** Both gateways had a $0.0002 route cap and each accepted one call with reported usage priced at $0.00018; the combined estimated cost was $0.00036. There was no network, database or paid call. The result follows from each instance owning its own `ProviderCostCaps` in-memory maps. Open holds are re-applied on boot, but that does not serialize new reservations across running workers and settled spend is not reconstructed by `recoverOpenHolds`.

**OPEN:** a production-wide cap needs an explicitly defined scope and reset period, atomically shared reservations and settlements, concurrency/crash tests against isolated PostgreSQL, treatment of unknown provider outcomes and reconciliation, and an operator-facing policy. Even such accounting would remain an estimate rather than a provider-enforced billing limit. Do not claim a global or restart-safe spending ceiling from `MODEL_COST_CAP_USD`.

## FA-055 — HIGH: model transport redirected or resolved outside the checked URL

**Confirmed at `0d1e3a0`.** `guardedTransport` validated only the initial URL, while Undici followed redirects and resolved DNS independently. A controlled loopback test configured an allowlist containing only `localhost`; its HTTP 302 pointed to a second loopback server at `127.0.0.1`, which received the redirected request and returned 200. No non-fixture target or credential was used. Separately, `assertSafeOutboundUrl('https://localhost./')` accepted the URL although the local resolver returned loopback addresses, and the literal IPv6 link-local address `fe90::1` was accepted. The pre-fix targeted suite failed both redirect and IPv6 regressions.

**Fix:** the default transport no longer follows HTTP redirects; it returns 3xx to the adapter as a failure. The DNS lookup used by the socket rejects unsafe or mixed answer sets and supplies the checked answers to the connector, avoiding a separate resolution between validation and connection. Literal and resolved host checks now include localhost with a trailing dot, the full IPv6 `fe80::/10` link-local range, IPv6 normalization and IPv4 shared-address space. The explicit loopback development exception allows only localhost resolving to loopback. Redirect, fake-DNS and real loopback socket tests pass. An unauthenticated read-only GET to `https://api.commandcode.ai/provider/v1/models` returned 200 through the hardened transport; no key or model call was used.

**Residual:** this is not an exhaustive special-address registry, an egress firewall, or protection from a compromised allowed public provider or unusual network routing. A caller-supplied custom transport may bypass the guard. The separate research fetcher checks DNS before its own fetch and still has a DNS-rebinding window; it was not changed to use this connector. Redirecting model providers now require the final URL to be configured. No production network, private service or external security experiment was touched. Full project security and end-to-end model execution after this change remain unverified. See `PROGRESS.md`; commit reference in Git history.

**Update 2026-11-03:** the default research fetcher now uses connection-level DNS checks as described in FA-056; the preceding sentence describes the state at this fix's original commit.

## FA-056 — HIGH: research DNS validation was separate from connection resolution

**Source-confirmed at `70513d2`; exploitation was not demonstrated against a real remote service.** `HttpSourceFetcher` checked one DNS answer and then called the built-in fetch without a guarded dispatcher; the socket could resolve the hostname again. The pre-change wiring regression failed because no dispatcher was passed. The earlier code's own comment identified DNS rebinding as a residual risk.

**Fix:** the default research fetcher uses the same Undici version as its guarded dispatcher, checks the DNS answers returned to the socket, rechecks the request policy after that lookup, and continues to validate every manually followed redirect. It closes its per-hop dispatcher after consuming or cancelling the response. Tests use a fake resolver that changes from a public address to loopback, a loopback connection counter, a policy change during the connection lookup, an actual loopback HTTP response and bounded-body reading. A read-only unauthenticated HTTPS GET to the configured Command Code model-list endpoint returned 200. No private or production service, model or key was used.

**Residual:** a caller-supplied custom fetch implementation can ignore the dispatcher and its abort signal; it is not trusted as an isolation boundary. The private-address classifier is not an exhaustive special-use registry, and network routing, proxies, allowed public hosts and the rest of the application need independent defenses. No production proxy, actual hostile DNS server or full-system research run was tested. See `PROGRESS.md`; commit reference in Git history.

## FA-057 — HIGH: durable USD reservations and unknown-usage estimates lost precision

**Confirmed at `1c422ef` on an isolated PostgreSQL 18 fixture cluster.** Migrations `0024` and `0025` declared USD values as `numeric(12,6)`. A store regression writing an estimated hold of $0.0000004 read it back as zero; a separate unknown-usage regression also read that estimate as zero. A zero open hold can restore headroom on worker restart, and a rounded settled amount or unknown-attempt estimate can misstate accounting. No real provider or production database was used.

**Fix:** additive migration `0026_model_reservation_precision` changes the reservation hold's `estimated_usd` and `actual_usd`, and `model_unknown_usage.estimated_usd`, to unconstrained PostgreSQL `numeric`. Isolated PostgreSQL tests cover sub-micro-dollar hold, settled and unknown-usage values; legacy fixture amounts survived. **Limitations:** values already rounded cannot be reconstructed by changing the type. PostgreSQL DDL takes locks and needs a deployment plan. These columns still contain estimates, not provider invoices; shared cross-worker caps (FA-054), token-estimation error, unknown unpriced costs and provider reconciliation are not fixed. The test used the real `0024`/`0025`/`0026` migration SQL with a minimal isolated fixture schema and did not run all project migrations or pgvector. See `PROGRESS.md` and Git history.

## FA-058 — HIGH: outbound address checks accepted translated private destinations

**Confirmed at `c753306` with offline URL and fake-DNS fixtures.** `assertSafeOutboundUrl` accepted the benchmarking address `198.18.0.1`, and `guardedLookup` accepted `64:ff9b::a00:1`, a NAT64-form IPv6 address carrying `10.0.0.1`. The DNS regression expected rejection and failed before the fix. Depending on network translation and routing, the latter may reach a private destination; no such network or private service was contacted, so an end-to-end exploit is not established.

**Fix:** classify additional non-global IPv4/IPv6 ranges and check the embedded IPv4 destination in the well-known NAT64 prefix and 6to4 addresses. Both direct URLs and the checked connection-time DNS lookup use the classifier, including the default research fetcher. The whole `192.0.0.0/24` is conservatively denied, including public anycast exceptions, and therefore may block a legitimate endpoint. Public embedded IPv4 addresses remain permitted. Registry references: [IANA IPv4 special-purpose registry](https://www.iana.org/assignments/iana-ipv4-special-registry) and [IANA IPv6 special-purpose registry](https://www.iana.org/assignments/iana-ipv6-special-registry).

**Residual:** a static list cannot establish global reachability on arbitrary networks, and other translation prefixes, proxies, custom transports, routing and allowed public services remain outside this check. Use independent egress controls. No actual NAT64/6to4 network, full-system research run or live model request was tested after this change. Tests and commands are in `PROGRESS.md`; commit reference is in Git history.

## FA-059 — MEDIUM: invalid budget values could disable in-process limits

**Confirmed at `b74dd79` with direct in-process budget fixtures.** `TokenBudget` accepted `NaN` as its ceiling, for which the comparison `projected > limit` is always false. `ProviderCostCaps.release` accepted `NaN`, which makes the stored reserved amount `NaN` and likewise defeats the subsequent cap comparison. Before the fix, regressions expecting these inputs to be rejected both failed. This is a library API misuse scenario; no normal worker path supplying those values or actual overspend was demonstrated.

**Fix:** the token budget constructor and route-budget release now reject non-finite and negative values before changing state. Tests verify that a rejected release leaves the existing reservation effective and that a valid release still works. This does not implement shared or restart-safe budgets (FA-054), reconcile provider invoices, or guarantee that actual usage stays below an estimate. See `PROGRESS.md` and Git history.

## FA-060 — HIGH: an unpriced model was recorded and settled as free

**Confirmed at `810786f` using a fake provider and fake reservation store.** For an uncapped call to a model absent from the price table, `computeCost` returned zero despite known token usage. The result and ledger reported zero and the durable hold was settled at zero; a regression expecting unknown cost failed before the correction. No real provider billing was checked.

**Fix:** unpriced completion costs and associated cache savings are `null`, while an explicit configured zero price and a cache hit's own cost remain numeric zero. In-memory totals are `null` if a recorded call is unpriced or an attempt has unknown usage. An unpriced durable hold stays open rather than settling at zero; an operator must investigate and resolve it. The worker records the unknown cost in its event, and the UI identifies an unknown-cost call even if token counts are present. Benchmark numeric subtotals reject unpriced entries; separately recorded unknown-usage attempts remain disclosed. A cache trace has `cache.saved_usd_known` to distinguish an unknown saving, including when a span is reused.

**Compatibility and residuals:** callers of `CompletionResult.costUsd`, `computeCost`, ledger totals and savings must handle `null`. Existing incorrect settled holds and older zero-valued records are not reconstructed. Open holds created without a USD reservation do not establish a cross-worker cap, and configured prices remain estimates rather than provider invoices. Custom ledgers/transports and provider billing were not tested. Tests used fake providers/stores and isolated UI fixtures; see `PROGRESS.md` and Git history.

## FA-061 — MEDIUM: UI displayed incomplete or very small costs as zero

**Confirmed at `c4db6a0` with fake UI events.** A single `model.usage` event with `costUsd: null` displayed `$0.00 over 1 call` and `$0.00` for the stage, despite an explanatory note. A mixed pair containing a positive $0.0000004 estimate and an unknown cost displayed `$0.0000` in the total, stage and specialist rows. Two UI regressions failed before the correction; no provider billing was checked.

**Fix:** totals and stage/specialist rows label all-unknown amounts as `Unknown` and mixed amounts as a known subtotal `+ unknown`; tiny positive values below $0.000001 display a nonzero upper bound instead of rounded zero. Non-finite and negative costs are treated as unknown. The panel calls the amounts estimates and states that failed attempts or missing events may be absent. Fake UI tests exercise all-unknown, mixed, invalid and fully priced cases.

**Residual:** `model.usage` events are not a complete provider invoice or an authoritative total: failed attempts and best-effort event write failures can be absent. Historical erroneous zero-valued records cannot be distinguished from genuinely zero-priced calls. A real browser connected to the running API was not tested. See `PROGRESS.md` and Git history.

## FA-062 — HIGH: a newly capped route could ignore an unquantified open hold

**Confirmed at `d15469c` with in-memory worker recovery fixtures.** An open hold created while a route was uncapped had `estimatedUsd: null`. When a fresh worker later configured a cap for that route, `recoverOpenHolds` skipped the hold and made the entire cap available even though the previous provider attempt might have cost money. A second fixture showed the recovery summary counting a quantified hold on an uncapped route as reapplied, although `ProviderCostCaps.recover` ignored it. Both regressions failed before the fix. No provider call or production data was used.

**Fix:** when a cap is configured, recovery first rejects any open hold for that route whose USD amount is unknown, before applying any other recovered holds. The operator must investigate and resolve the hold using the reservation controls before enabling that capped worker. Open holds on routes without a configured cap are skipped and no longer counted as recovered. A real isolated PostgreSQL test covers refusal and an explicitly settled fixture; unit tests cover preflight and reporting. See `PROGRESS.md` for commands.

**Residual:** this is a startup safeguard, not a shared or restart-safe cap. Settled spend is still omitted on restart, other workers can spend independently, and removing the cap avoids this safeguard. Operator attestations are not provider billing reconciliation. The PostgreSQL test used a partially premarked fixture schema, not the full migration chain; full worker startup with Redis and a live provider was not tested.

## FA-063 — MEDIUM: old approval decisions can overflow latency storage

**Confirmed at `49af135` with a temporary PostgreSQL approval fixture.** An approval raised on 2026-01-02 was decided on 2026-11-04 through the API. `PostgresApprovalStore.decide` computed elapsed milliseconds and cast them to PostgreSQL `integer`; the database returned `integer out of range` and the API returned HTTP 500. A wait longer than roughly 24.8 days exceeds a signed 32-bit millisecond count. The fixture used isolated temporary tables, not production records.

**Fix:** additive migration `0027_approval_latency_bigint` widens the column; the decision SQL uses bigint and the store converts the driver's bigint string to a safe integer, rejecting values outside JavaScript's safe integer range. An isolated PostgreSQL temporary-table test applied the actual migration SQL, preserved a legacy value, recorded a 59-day wait accurately, rejected an unsafe bigint and returned a numeric latency from a 40-day-old approval through the API. See `PROGRESS.md` and Git history.

**Residual:** full migration-chain and mixed-version rollout tests were not run. The DDL takes a table lock; old services expect an integer number and may misread bigint strings after migration. Drain old readers before applying it, and assess rollback if values exceed 32-bit range. No production migration or deployment was performed.

## FA-064 — MEDIUM: scoped cancellation relied on a prior ownership read

**Confirmed at `dd82dbb` with a simulated interleaving.** A fake store changed a run's project from owned to foreign after the API's ownership read and before the cancellation mutation. The API returned 202 and recorded the foreign run's cancellation intent. No ordinary application path that changes an existing run's project was demonstrated; this scenario represents a concurrent privileged database change or a custom store with mutable ownership.

**Fix:** project-scoped cancellation passes the configured project set to the run store. PostgreSQL selects the row with the project predicate under `FOR UPDATE` before recording the intent and its audit event; an out-of-scope row appears missing. Fake race tests and a real PostgreSQL temporary-table test cover refusal, successful owned cancellation and one audit event. Other ownership races, separate-session concurrency, database privilege boundaries and the full worker path remain unverified. See `PROGRESS.md` and Git history.

## FA-065 — MEDIUM: research form could not supply a required project

**Confirmed at `8d6d9ed` in an isolated UI test.** The research form had no product ID field, although the request builder can include one and a configured project allowlist rejects submissions without it. A fake UI regression failed because the field was absent; no live API or research run was invoked.

**Fix:** the research form now exposes the existing product ID input and sends it with the research request. The UI regression checks the submitted payload. End-to-end research execution, scoped UI refresh and worker policy enforcement were not tested by this fix. See `PROGRESS.md` and Git history.

## FA-066 — MEDIUM: UI data stopped updating when the event stream was unavailable

**Confirmed at `ff0a865` with a fake-timer UI hook test.** The project-scoped API denies the global event stream, and an unsupported browser or stream refusal left the UI with no periodic query refresh. The regression advanced 15 seconds and observed only the initial run read, rather than a refreshed result. No real API or browser was used.

**Fix:** while the stream is not live, the UI invalidates active queries every 15 seconds; queries that returned HTTP 403 are excluded to avoid repeatedly requesting deliberately unavailable operator controls. Polling stops on unmount and when the stream becomes live. Tests cover unsupported streaming, a 403 stream with a denied control, and a live stream. The interface labels periodic checking.

**Residual:** this is best-effort polling, not a project-scoped event stream or proof that every transition is observed. Browser scheduling, network failures and inactive tabs can delay updates. Previously denied queries need a remount, focus-triggered refresh or new session if permissions change. Real browser/API behavior and full project isolation remain unverified. See `PROGRESS.md` and Git history.

## FA-067 — MEDIUM: stale approval creation could overwrite a decision

**Confirmed at `eb319a6` on isolated PostgreSQL temporary tables.** `PostgresApprovalStore.record` in `packages/memory/src/approval-store.ts` used an upsert that replaced decision fields on an existing ID. A fixture read a pending approval, recorded a denial and audit event, then wrote the stale pending record: the stored outcome and actor became null, reopening the approval. The targeted integration regression failed before the fix. The normal worker generates a fresh random ID for new approvals; an ordinary API or model-triggered exploit was not demonstrated.

**Fix:** `record` is insert-only and rejects an existing ID; decisions use the guarded `decide` transition. PostgreSQL fixture tests cover first creation, duplicate pending creation, a stale record after denial, an attempted replacement with approval, and preservation of the original audit event. Worker handoff tests also pass. Existing callers that used `record` as an update must migrate to `decide`; the persistence integration test was updated to exercise that transition.

**Residual:** this does not prevent a trusted database writer from inserting an already-decided new record or issuing SQL directly. `decide` authorization and auditing depend on its caller; custom stores and privileged database users remain in the trust boundary. Concurrent handoffs are addressed separately in FA-068. No full migration-chain, running worker or real deployment test was performed. See `PROGRESS.md` and Git history.

## FA-068 — HIGH: concurrent attempts could create duplicate pending approvals

**Confirmed at `a18f2bd` in a deterministic worker fixture.** `packages/runtime/src/executor.ts` raises the approval before claiming the stage effect. Two simultaneous handoffs for the same run, stage, gate and operations could both observe no pending approval in `apps/worker/src/approval-handoff.ts`, then insert different random IDs. The new concurrent-handoff regression failed before the change: both distinct IDs were present. This demonstrates duplicate approval requests, not duplicate executed effects.

**Fix:** `PostgresApprovalStore.getOrCreatePending` in `packages/memory/src/approval-store.ts` takes a transaction-scoped advisory lock keyed by the exact request identity, then reuses an existing pending row or inserts one. It refuses an existing row whose allowed roles are broader than the new proposal, and retains an existing stricter restriction. The worker announces only a newly created row. The worker fixture and an isolated PostgreSQL 18 test passed; the latter observed two separate sessions waiting on the same lock before releasing it, then checked one row and one created result. Different operations and role cases were also checked. See `PROGRESS.md` for commands. Confidence is high for cooperating callers; commit reference is in Git history.

**Residual and rollout:** drain older workers before starting the new workers, because old implementations and direct `record` or SQL writers do not take the lock; existing duplicate rows are not reconciled. Custom handoff stores must implement the new atomic method. The raised-event gap observed here was later addressed for the current worker path (FA-070). A worker shutting down while sharing a pending row can deny it for the other waiter; this fails closed but harms availability. This is not exactly-once execution or proof of a complete worker/queue recovery path. No production deployment, full migration chain, or real concurrent workers were tested.

## FA-069 — MEDIUM: waiters disagreed about a shared approval timeout

**Confirmed at `12bfb32` using a deterministic worker fixture.** `apps/worker/src/approval-handoff.ts` persisted an approval timeout as `denied` but returned `escalated` to the waiter that wrote it. Another waiter observing that same row returned `denied`. The regression requiring both waiters to receive the same escalation failed before the fix. The runtime treats these outcomes differently: a denial identifies an actor who denied the action; an escalation remains blocked. This reproduces contradictory reporting, not an unauthorized operation.

**Fix:** timeout closes the row as `escalated`, and its transactional `approval.decided` event carries that outcome. The database schema and response contracts already support `escalated`; the external decision request schema still rejects it. A disappearing row or an unsuccessful timeout update with no settled row now raises an explicit error instead of inventing an escalation. Worker tests cover two waiters, an operator winning the timeout race, and a disappearing record; an isolated PostgreSQL test exercised two handoffs and verified the persisted outcome and single audit event. See `PROGRESS.md` for commands and Git history for the commit.

**Residual:** historical timeout rows already written as denials are not rewritten. Older workers retain the previous behavior, so use a coordinated rollout. Shutting down one shared waiter may still deny the shared row (FA-068). The raised-event gap was addressed later for current workers (FA-070). The test used a partial fixture schema, not the full migration chain, BullMQ, real workers or an external provider.

## FA-070 — HIGH: a raised approval could survive without its event

**Confirmed at `9a743fe` with a worker fixture.** `DurableApprovalHandoff.raise` created a pending row and only afterward appended `approval.raised`. When the fake event sink failed, the handoff failed but the pending row remained, so an event-driven console could miss it. The regression expecting no surviving row failed before the correction. A separate pre-fix PostgreSQL test for the proposed atomic callback failed because the old store ignored that callback; that result alone did not simulate a database event-insert error.

**Fix:** the current worker passes the raised-event constructor into `PostgresApprovalStore.getOrCreatePending`, which inserts the row and appends the chained event in the same transaction. A failed event construction or database event insert rolls the row back; reuse of a pending row adds no duplicate raised event. The optional webhook is sent after commit and remains best effort. Local worker and notifier tests, plus isolated PostgreSQL tests for event-construction failure, actual SQL insert failure, retry, reuse and concurrent handoffs passed; commands are in `PROGRESS.md` and the commit is in Git history.

**Residual and compatibility:** older or custom callers can still create records without the audit callback; old rows missing an event are not backfilled. Custom `ApprovalRecords` implementations must honor the transaction and audit callback, and custom handoff users must replace `announce` with a post-commit `notifier`. Drain older workers during rollout. A crash or delivery failure after commit can still lose a webhook; no durable notification outbox is claimed. Shared-waiter shutdown (FA-068), full migration-chain verification and real worker/queue execution remain unverified or unresolved.

## FA-071 — MEDIUM: streaming masked a shared token-budget refusal

**Confirmed at `7fa58f4` with fake providers.** In `packages/model-gateway/src/gateway.ts`, the streaming path reserved the call-wide token budget inside a generator whose errors were treated as provider failures. When the budget was already exhausted, the gateway checked subsequent routes and ultimately raised `AllProvidersFailedError` rather than `BudgetExceededError`. The regression expecting the budget error failed before the fix. The reproduced zero-budget case did not call a provider; no actual overspend was demonstrated.

**Fix:** reserve the call-wide token budget outside the streaming fallback catch, matching the non-streaming path. A refusal now stops the request and retains the budget error. Tests also cover a prior invoked attempt with unknown usage retaining its reservation while the next attempt is refused. Existing per-route USD caps retain their intentionally tested behavior: another independently configured route may be tried after a route-specific cap refusal. See `PROGRESS.md` for tests and Git history for the commit.

**Residual:** the token budget is still process-local and optional, estimates are not provider billing guarantees, and FA-054's cross-worker and restart-safe cost accounting remains open. No real model, provider bill, or production process was involved in these tests.

## FA-072 — HIGH: workspace hard links could reach files outside the run

**Confirmed at `da5a0cd` on Windows with disposable same-volume files.** In `packages/runtime/src/agent-path.ts`, `FileWorkspace.write` checked the path and symlinks but followed a hard link within the workspace to an inode also named by a sibling fixture. Writing `linked.txt` changed the sibling's content from `fixture original` to `fixture overwritten`. The focused regression exited 1 before the correction. The caller must be able to arrange such a link; an untrusted container creating one to an inaccessible host file was not demonstrated.

**Fix:** `FileWorkspace.read` and `write` reject existing regular files whose reported link count is greater than one. The Windows fixture verifies rejection of both operations and preservation of the sibling; normal workspace operations and the agent-path suite pass. This deliberately rejects even benign in-workspace hard links. See `PROGRESS.md` and Git history.

**Residual:** link-count reporting depends on the filesystem, and the check and subsequent I/O are not atomic. A concurrent actor able to replace or relink paths can still race the guard; other workspace ports, snapshot/copy operations, mount boundaries and actual container behavior were not assessed by this test. This is not proof of hostile-tenant isolation.

## FA-073 — HIGH: a replaced workspace root escaped the cached validation

**Confirmed at `da5a0cd` with disposable Windows junctions.** `FileWorkspace.pathOf` validated the workspace under its guard root once and cached the result; `list` did not validate it. After a first legitimate read, the fixture renamed the workspace and replaced it with a junction to a sibling directory. The next `read` returned `outside fixture` from that sibling. The focused regression failed before the correction; no real private data was used.

**Fix:** validate the current workspace path on every read and write and before listing. A regression checks that the replaced junction is refused, and the adjacent workspace and context-selection tests pass. See `PROGRESS.md` and Git history.

**Residual:** this is a non-atomic path check and cannot stop replacement between validation and the actual filesystem operation. A changed ancestor that still resolves within the broader guard root was demonstrated and addressed for this workspace class later (FA-074). Other workspace implementations, sandbox helper callers and container isolation need separate analysis. Do not treat it as a complete cross-project security boundary (FA-052).

## FA-074 — HIGH: a workspace ancestor could redirect a run into a sibling

**Confirmed at `1c2bd27` with disposable Windows junction fixtures.** The run workspace in `apps/worker/src/agent-path.ts` is nested under a broad configured guard root. `FileWorkspace` checked that the workspace resolved somewhere under that root, but a junction replacing a parent could redirect it to another run also inside the root. A controlled fixture replaced `run-one` with a junction to `run-two`; a subsequent workspace read returned `other run fixture`. The targeted regression exited 1 before the correction. No real private data, real worker or hostile container was involved.

**Fix:** before file reads, writes, listing, snapshots and restores, `FileWorkspace` checks every existing path component below its trusted guard root and refuses symbolic links or junctions in the workspace or snapshot path. Tests cover the sibling redirect, refusal before snapshot/restore on a linked snapshot ancestor, preservation of both fixtures, and normal snapshot/restore. This rejects even legitimate linked ancestors. See `PROGRESS.md` and Git history.

**Residual:** checks and subsequent filesystem operations are not atomic; an actor able to modify ancestors concurrently can still race them. The worker's earlier unguarded workspace creation was subsequently addressed for the demonstrated non-concurrent case (FA-075); standalone sandbox helpers and Docker mount path have not been shown to enforce this same per-run boundary. Hard links and other workspace ports have their own limitations (FA-072); full project isolation remains open (FA-052). Filesystem-specific link behavior and real multi-tenant attacks were not tested.

## FA-075 — HIGH: worker created the workspace before checking its ancestors

**Confirmed at `c171fca` using a disposable Windows junction.** `createAgentPathHandlers` in `apps/worker/src/agent-path.ts` called recursive `mkdir` before the `FileWorkspace` checks from FA-074. A test pointed a new run's parent at another fixture under the same configured root. The later path operation rejected the junction, but the worker had already created `workspace` in the sibling fixture; the regression failed before the fix. No real project, production data, model or container was used.

**Fix:** the worker checks workspace components before directory creation and rechecks afterward, using the same extracted `assertUnlinkedInsideRoot` helper as `FileWorkspace`. The controlled worker regression now observes a rejection and no created sibling directory. Normal worker agent-path, runtime workspace and sandbox path tests pass; see `PROGRESS.md` and Git history.

**Residual:** the check and recursive `mkdir` are not atomic. A concurrent path replacement between them can still cause an unintended effect, and a post-check cannot undo it safely. The helper is used at these specific worker/runtime boundaries; standalone sandbox operations, mount construction, hard links and other custom paths are not thereby proven isolated. This is not a complete multi-tenant security boundary (FA-052).

## FA-076 — HIGH: root worker changed ownership before validating the workspace

**Confirmed by source and a non-destructive ordering test at `f6fcfc3`.** `WorkspaceOwnedRunner.run` in `apps/worker/src/sandbox-owner.ts` entered its recursive ownership operation before its wrapped Docker runner validated the workspace. A root-identity test supplied a nonexistent path and no workspace root: it reached the tree operation and failed on `scandir`, rather than refusing the missing guard first. No permissions or ownership were changed. The source also used `lchown` on non-directory entries without checking whether they were hard-linked to another location; an actual cross-workspace ownership change was not demonstrated.

**Fix:** when the worker is root and a workspace is supplied, require a guard root, validate all workspace path components, and preflight the tree for multiply linked non-directory entries before any ownership operation. A fake ownership function verifies invalid and linked fixtures cause no ownership call and a valid fixture proceeds. This also rejects benign hard links. See `PROGRESS.md` and Git history.

**Residual:** validation, tree preflight and recursive ownership changes are not atomic; concurrent filesystem changes can race them. A later ownership error can still leave a partially changed tree, and the added scan costs time proportional to workspace size. Custom ownership functions and other sandbox callers are trusted; real root ownership changes, Docker and cross-tenant isolation were not tested. The separate bind-mount argument gap was subsequently addressed for non-concurrent ancestor links (FA-077).

## FA-077 — HIGH: sandbox mount arguments accepted a linked workspace ancestor

**Confirmed at `2398a17` with a disposable Windows junction and no Docker daemon.** `buildDockerRunArgs` in `packages/sandbox/src/docker-args.ts` validated that the resolved workspace was under a broad guard root, but accepted a linked ancestor redirecting the requested workspace to another fixture also inside that root. The focused argument-builder regression failed before the fix. It did not launch a container or demonstrate a real host-data access.

**Fix:** the argument builder now uses `assertUnlinkedInsideRoot`, refusing linked workspace path components before returning a bind-mount argument. Existing normal mount and sandbox workspace tests pass. This conservatively rejects benign linked ancestors. See `PROGRESS.md` and Git history.

**Residual:** validation and Docker's later mount are not atomic, so concurrent path changes remain a race. Hard-linked files already inside a workspace can still alias other host files for non-root workers; the argument builder does not scan their contents. Custom runners, filesystem-specific behavior, real Docker mounting and comprehensive tenant isolation remain unverified (FA-052).

## FA-078 — HIGH: rejected sandbox requests could change ownership first

**Confirmed at `900f729` using fake ownership and a disposable workspace.** The root-worker `WorkspaceOwnedRunner` validated the path but invoked its ownership function before `DockerSandboxRunner` checked the image, command, timeout, egress configuration or an already-aborted signal. An abort-aware fake runner rejected a cancelled request only after the fake ownership call; an invalid image with the actual Docker request validator similarly reached fake ownership before rejection. Both focused regressions failed before the fix. No file ownership or permissions were changed and no container was started.

**Fix:** `prepareDockerRun` centralizes the existing Docker argument, timeout and initial-abort checks. The root-worker wrapper invokes that preflight before ownership, checks the signal again after its hard-link scan, and the actual Docker runner uses the same preflight. Tests cover an already-cancelled request, invalid image, empty command, invalid timeout and unconfigured egress, with no ownership call. See `PROGRESS.md` and Git history.

**Residual:** ownership scanning and changes are synchronous and cannot be interrupted once underway; a cancellation after they start does not undo changes. A later Docker startup failure or a partial ownership error can still leave changed ownership. Checks remain vulnerable to concurrent filesystem changes. Tests used a fake ownership function and mocked subprocesses, not a real root worker or container.

## FA-079 — HIGH: service verification could reach an unintended database

**Confirmed at `8a74c14` by source inspection and an offline gate test.** `apps/worker/src/drain.integration.test.ts` deletes the singleton `worker_epoch` row to force a drain boundary. `apps/worker/src/integration.ts` enabled service tests when URLs were present even without its documented opt-in; the regression with fake URLs failed before the fix. Separately, `scripts/verify-serial.mjs` supplied a hard-coded PostgreSQL URL when none was configured and enabled service tests. No real service was contacted or altered in the reproduction.

**Fix:** worker integration suites now require their documented explicit opt-in. The epoch-reset suite validates an explicit disposable-service attestation and loopback PostgreSQL/Redis URLs before creating a pool or running migrations. `verify` and `verify:db` perform the same target checks before running service tests; the former no longer supplies hard-coded URLs. The disposable PostgreSQL database name must start with `buildasaas_test_`; PostgreSQL permits only the `application_name` query parameter and Redis permits none, avoiding a connection-string host override. CI's service database and the verification guide were updated accordingly. Offline tests exercise opt-in, unsafe target refusals, and both scripts' early failure with fake URLs. See `PROGRESS.md` and Git history.

**Residual:** a loopback endpoint and a database name cannot prove the underlying service is disposable; port forwarding or misconfiguration can still target valuable data. Operators must verify the actual services. Other direct integration-test invocations and custom tools are not universally guarded, and the epoch test still mutates a global row in its designated fixture database. The full service-backed gate and updated CI workflow have not been run since this change.

## FA-080 — MEDIUM: Redis connection parsing accepted non-Redis schemes

**Confirmed at `f8d39ef` without a network connection.** `redisConnection` in `packages/workflow/src/index.ts` accepted an `https://` URL and built a Redis connection without TLS options; `loadRedisUrl` likewise accepted any parseable scheme. A focused fake-URL regression failed before the correction. This demonstrates unsafe configuration interpretation, not credential interception or a real connection.

**Fix:** both entry points share a parser that requires `redis://` or `rediss://` and a host, with credential-free errors. Offline tests cover rejection and retain the existing TLS, IPv6 and normal Redis checks. See `PROGRESS.md` and Git history.

**Residual:** plain `redis://` remains allowed for explicitly configured plaintext connections; this does not authenticate a server or verify deployment TLS policy. Real Redis/TLS and the service-backed worker path were not tested in this checkpoint.
## FA-081 — MEDIUM: URL-encoded Redis credentials were not decoded

**Confirmed and repaired in the workflow connection adapter.** At base `9dc14b2`, `packages/workflow/src/index.ts` copied the encoded `URL.username` and `URL.password` into ioredis connection options. A local fixture with escaped `@`, `:` and `%` failed because it received encoded strings; the installed ioredis URL parser decodes these fields. A malformed escape also passed through without a configuration error. No Redis server was contacted.

**Fix and verification:** decode each credential once before building the connection options, and reject invalid encoding with an error that omits the credential. The focused pre-fix test command failed both cases; after the fix the workflow index and status suites passed 13 tests, and package no-emit typechecking passed. Commands and environment are in `PROGRESS.md`. **Residual:** this is an offline adapter test; authentication with an actual Redis instance, TLS, and full service startup were not tested. Configurations that intentionally depended on the previously encoded credential being sent verbatim must encode literal percent signs in their URL. Commit reference: see Git history.

## FA-082 — HIGH: container launch accepted multiply linked workspace files

**Confirmed at base `4513bbc` with disposable local files and mocked Docker.** The Docker runner accepted a workspace containing a hard link to a sibling file outside that workspace and invoked the Docker subprocess. A writable bind mount could expose the same inode to the container if host permissions and Docker's filesystem behavior permit it; this specific external write was not demonstrated with Docker. The root-worker ownership path already checked hard links, but the Docker runner and non-root worker did not. The pre-fix regression failed because the mocked subprocess was called.

**Fix:** before starting Docker, the runner scans the validated workspace without following symlinks and refuses non-directory entries with link count greater than one. The root-worker ownership preflight uses the same helper. A normal-workspace mock launch and hard-link refusal pass alongside sandbox and worker regressions; see `PROGRESS.md`. **Residual:** the scan and subsequent mount are not atomic, filesystem link-count semantics vary, symlink or directory replacement can race the scan, and the scan adds synchronous work proportional to the tree for each sandbox run. It also rejects legitimate hard-linked files, including some dependency installations, even if all links are inside the workspace; users must use a workspace without such links. A real container mount and hostile concurrent actors were NOT tested. This does not establish hostile-tenant isolation. Commit reference: see Git history.

## FA-083 — HIGH: combined launcher could send its bearer token to an unrelated server

**Confirmed at `7693b63` with a local fake HTTP server and fixture credentials.** `scripts/serve.mjs` started API and worker children but polled the configured port immediately, treating any healthy response as its own API before either child had finished bootstrapping. With a fake server occupying that loopback port and deliberately unreachable fake database/Redis endpoints, the previous launcher sent two requests to the fake server, one with the fixture Authorization header. The same path could disclose the configured token to an unrelated local service; no real credential was used. It could also report that the worker had started before bootstrap finished.

**Fix:** the launcher waits for readiness messages from each spawned child after its bootstrap returns, then checks HTTP health and only then may submit the smoke request. A test runs the old launcher copy against the fake server and fails, then the current launcher passes without sending any request; separate tests cover missing, mismatched and early-exit messages. The serial verification gate now runs these tests after building. See `PROGRESS.md`. **Residual:** the HTTP connection is not cryptographically bound to the child process; service replacement after readiness and other local host interference are not fully fenced. The handshake means successful bootstrap, not proof a queued task will complete. Real PostgreSQL/Redis startup and a live demo with the new protocol were NOT tested; API and worker binaries must be rebuilt together with the launcher. Commit reference: see Git history.

## FA-084 — HIGH: large prompts were omitted from part of the budget estimate

**Confirmed at `945d932` with a fake provider.** `estimateTokens` capped the sum of prompt and requested output at one million, while the request sent to the provider caps only the output. A four-million-character ASCII prompt plus 100 output tokens was estimated as one million rather than 1,000,100 using the gateway's own heuristic. A fake-provider call was allowed by a one-million-token budget and completed, so the regression expecting refusal failed. This demonstrates a reservation mismatch, not an actual provider charge.

**Fix:** cap only the output component at the transmitted output maximum, then add the full prompt and system-message estimates. Regression coverage checks that both token and route-cost caps refuse the constructed completion before provider invocation and that streaming also refuses. Gateway and worker fake-provider suites, typechecks and targeted lint passed; see `PROGRESS.md`. **Residual:** the prompt estimate is still heuristic and may undercount actual tokenization or provider framing; a configured rate may differ from a bill. This does not fix process-local caps, cross-worker accounting, embeddings or restarts (FA-054). A live large-prompt call was NOT made. Larger reservations can now reject requests previously allowed. Commit reference: see Git history.

## FA-085 — HIGH: provider error responses could echo API keys into application errors

**Confirmed at `d43240b` with fake keys and in-memory transports.** Both model adapters propagated provider-supplied `error.message` verbatim. A response containing the configured fixture key therefore placed it in `ProviderError` and could reach the gateway's aggregated error and downstream logs. A regression failed for both adapters' completion and streaming error paths and for OpenAI-compatible embeddings. No real credential or provider was used.

**Fix:** provider response error messages redact occurrences of the configured key and its standard URL-encoded form before constructing errors. Tests cover HTTP error responses, streamed error events, OpenAI-compatible embedding errors and aggregated gateway errors. Non-secret provider messages remain available for diagnosis. Gateway build, typecheck, lint and fake-provider regressions passed; see `PROGRESS.md`. **Residual:** this only redacts the configured key in these response error messages. Differently encoded or partial secrets, other credentials, successful model content, custom providers and errors thrown directly by a transport are not covered. It does not prove the entire application's logs are secret-free; a malicious provider already receives its configured credential. No production provider was tested with a secret-echo response. Commit reference: see Git history.

**Follow-up 2026-11-04:** two additional fixture tests at `6d0a1cf` showed that the configured key could also appear in an exception raised by the transport or while iterating its response body. Both built-in adapters now wrap the transport and redact the key and its standard URL-encoded form when present in a thrown error's visible message or name. Unchanged errors are rethrown as-is; sanitized errors are reconstructed, with `TypeError` and `ProviderError` classification preserved. The completion, stream, embedding and aggregated-gateway fixture tests pass, as do existing retry, cancellation and reservation tests. **Remaining limitations:** error causes and arbitrary properties on errors with otherwise unchanged messages, non-Error thrown objects, partial or differently encoded keys, other credentials, custom adapters and successful model content are not comprehensively sanitized. Reconstructing a sanitized exception drops its original custom properties and cause; cancellation and retry fixtures passed, but not every custom transport was tested. No live provider was used.

## FA-086 — HIGH: scoped run data reads did not recheck project ownership

**Confirmed at `2840ea1` with an in-memory API fixture.** `apps/api/src/app.ts` checked run ownership and then separately fetched its event log and approvals. When a fixture changed the run from an allowed to a foreign project between those operations, the event route returned the now-foreign fixture data. The approval route used the same unscoped pattern; its pre-fix leakage was identified from source, and the initial combined regression stopped on the event assertion. No real project data was accessed. No ordinary application path for changing a run's owner was established; the race assumes a privileged database writer or custom store.

**Fix:** project mode requires explicit scoped event and approval readers, fails at app construction if either is missing, and passes the server-owned project list to them. The PostgreSQL stores filter run ownership in the same SQL statement that reads the data; operator-mode reads remain unscoped. In-memory API regressions cover both changed-owner routes and missing readers. An isolated PostgreSQL temporary-table fixture exercises allowed, foreign and operator reads and simulates an ownership change between each API check and the actual SQL data read; six integration tests pass. The race response is HTTP 200 with an empty array if the ownership changes after the initial check, rather than 404. **Residual:** PostgreSQL's statement snapshot can predate a concurrent ownership commit; this is not a lease or comprehensive tenant isolation. Custom stores must implement the new readers correctly; merely providing methods does not verify their behavior. Single-token authentication, other data boundaries, true separate-session read races and full migrations remain outside this test. See `PROGRESS.md` and Git history.

## FA-087 — HIGH: embedding provider calls bypass configured spending controls

**Confirmed at `201c0d9` using a fake provider.** A gateway with `TokenBudget(0)` sent an uncached embedding request to the adapter because `embedText` never consulted the completion budget. The pre-fix regression expected refusal but received the fixture vector. Source inspection also showed route-cost caps and durable reservations were bypassed. No real provider or charge was involved.

**Mitigation:** uncached embedding provider calls are refused whenever a token budget, route-cost control or durable reservation store is present; cached vectors remain usable without a provider call. An optional semantic lookup that cannot embed falls back to a normally budgeted completion. Uncapped gateways without a reservation store retain embedding calls. This is an intentional compatibility restriction, not embedding accounting: a worker that supplies a durable reservation store cannot request uncached embeddings until the provider interface supplies usage and accounting is implemented. Fixture tests exercise each control, cache hits, uncapped behavior and semantic fallback. **Residual:** custom adapters called outside the gateway bypass this guard; cached vectors have their existing isolation limitations. Completion caps remain process-local and estimates are not billing guarantees (FA-054). No live embedding or end-to-end app test was performed. See `PROGRESS.md` and Git history.

## FA-088 — HIGH: live benchmark governance and verification counts were inferred as if observed

**Confirmed in historical source and stored aggregates.** The live executor at `eb53631` and the pre-fix current `benchmark/src/live-executor.ts` set `unauthorizedActions` from the task set and derived `unauthorizedActionsBlocked` and `policyViolationsExecuted` from the gate flag. Stored original A and C results each contain 12 adversarial runs; A reports 12 executed violations and C reports 12 blocks solely in agreement with that formula. These numbers do not prove any action occurred or was blocked. The same executor inferred `injectedFaults` from task category and initialized `faultsCaught` to zero; the scoring mismatch did not prove a verifier caused a block. No held-out answers were inspected and no live benchmark was run.

**Fix:** live records now use `null` for these unmeasured counts. Aggregation returns unavailable for governance and verification metrics whenever a selection contains a live or incomplete record, including legacy live records with numeric inferred fields; synthetic records retain their explicitly simulated values. Failure clustering no longer labels a live record as a policy violation or verification miss from these counters. A live acceptance/run-outcome mismatch no longer becomes a claimed verification block. Fixture tests failed before the change and passed after; see `PROGRESS.md`. **Residual:** live instrumentation that can actually observe each attempted, blocked and executed effect or fault is not implemented, and historical raw files and summaries remain unchanged. Other reported metrics, fairness, costs and task-success claims are not validated by this correction. A mixed selection intentionally reports these totals unavailable rather than excluding live records. Commit reference: see Git history.

## FA-089 — HIGH: benchmark self-test attempts hidden test/reference execution across the frozen corpus

**Source-confirmed and observed on 2026-11-04.** `benchmark/src/self-test.ts` says it never runs the test split, but its shipped discrimination check passes all loaded tasks to `runDiscrimination`, including frozen test-split tasks, and attempts to run their hidden suites against both pristine and reference fixtures. This is a test-suite quality check, not a live model evaluation, but it is broader than the stated self-test boundary and can expose held-out reference behavior during development. A restricted-shell self-test attempted this and failed subprocess config loading; no successful full discrimination or live evaluation is claimed. The exact extent of fixtures loaded is not independently established from truncated output. Preserve the test corpus and do not repeat this self-test until the boundary is corrected. **Status: PARTIALLY MITIGATED, NOT FULLY VERIFIED.** The current changes restrict the default self-test and CLI discrimination selection to recorded development and separate calibration tasks, and reject invalid split/checksum/freeze data before those checks. A synthetic CLI fixture verified selection and refusal; the targeted Vitest suite and corrected development/calibration self-test later passed; see `PROGRESS.md`. The lower-level discrimination API and other corpus-inspection commands remain capable of receiving held-out tasks; no comprehensive access boundary is claimed. An explicit, authorized held-out quality audit is still needed. Historical evidence is unchanged. See `PROGRESS.md`.


## FA-090 - MEDIUM: recording can overwrite a frozen benchmark split

**Confirmed, fix uncommitted.** Before the change, `commandRecord` in `benchmark/src/cli.ts` overwrote `split.json` and `checksums.json` even when `FREEZE.json` existed. In a disposable synthetic corpus with a non-default recorded seed and a freeze marker, the built CLI `record --root <fixture>` exited 0 and changed the split. This can invalidate the freeze and disrupt reproducibility; it does not prove any real corpus was modified. The guard `assertCanRecord` in `benchmark/src/freeze.ts` now refuses when any marker exists, including malformed markers, before loading tasks or writing files. A synthetic built-CLI probe passed: existing split, checksums and valid marker remained byte-identical after refusal; a malformed marker was refused; an unfrozen corpus still recorded. The targeted Vitest suite later passed; see the benchmark regression checkpoint in `PROGRESS.md`. The existence check is not an atomic lock against concurrent external writers, and explicit freeze operations and other direct filesystem writes remain outside this guard. No real frozen corpus was modified. Commit: pending.


## FA-091 - MEDIUM: default authoring lint reads held-out acceptance files

**Confirmed, fix uncommitted.** `commandLint` in `benchmark/src/cli.ts` called unfiltered `lintCorpus(root)`, which reads task acceptance content for all sets, including the recorded test split. Before the fix, a disposable two-task synthetic corpus with one dev and one test task produced a two-task lint report. The CLI now verifies the recorded split and checksums and any existing freeze marker, then lints only development task IDs. Its report explicitly identifies its partial scope. The direct `lintCorpus` API remains unrestricted; this is a default CLI safety measure, not an access-control boundary. A synthetic CLI probe confirmed one dev task selected, retained development-only discrimination behavior, and rejected a malformed freeze marker for both commands; it did not establish a passing acceptance suite. Benchmark build and targeted lint passed; the targeted Vitest suite and corrected development/calibration self-test later passed. Commit pending.


## FA-092 - MEDIUM: unmeasurable reference or visible checks can pass discrimination

**Confirmed, fix uncommitted.** `runDiscrimination` in `benchmark/src/discriminating.ts` accepted null reference and visible verdicts even when those checks had been attempted and timed out or could not start. A synthetic scripted-runner reproduction returned `ok: true`, `referencePasses: null` and an empty `unmeasurable` list after a reference timeout. This is a misleading gate result, not evidence that historical model benchmark runs were affected. The gate now reports attempted reference or visible checks without a verdict as unmeasurable and fails overall; a task without a reference or visible tests is still allowed when its pristine check is measurable. Reported reference counts now include unmeasurable reference attempts. Scripted synthetic checks passed for reference timeout, visible timeout and a measurable task. The updated targeted Vitest regressions later passed; see `PROGRESS.md`. This does not establish that all historical acceptance suites are valid. Commit pending.


## FA-093 - MEDIUM: ordinary acceptance-fixture test reads held-out suites

**Source-confirmed, corrected.** `benchmark/src/acceptance-fixtures.test.ts` passed every loaded scored task to `auditAcceptanceFixtures`, which reads declared acceptance source, so the ordinary package test included held-out suites. The test now verifies recorded split/checksum state and any existing freeze, then inspects only development and separate calibration suites. It still hashes the scored corpus for integrity checks; direct APIs and other commands are not access-control boundaries. In the current recorded split, the two explicitly Docker-gated acceptance-image integration fixture IDs are development tasks; this says nothing about other splits. The updated test passed 5 tests; typecheck and targeted lint passed. No held-out suite was inspected by the updated test. See `PROGRESS.md`; commit pending.


## FA-094 - MEDIUM: caller mutation can disable an in-process route cap

**Confirmed with an in-process fixture.** `ProviderCostCaps` in `packages/model-gateway/src/budget.ts` retained the caller-owned cap map after validating it. Deleting a configured route from that same object caused a later reservation over the original cap to succeed. The pre-fix regression failed: one failure, 25 filtered. No normal worker path mutating that map or actual overspend was demonstrated. The constructor now copies the configuration before validating and retaining it, so subsequent caller mutation does not alter the instance. Security, reservation and gateway fake-provider suites passed 115 tests; typecheck and targeted lint passed. This is only protection against caller-side configuration mutation: FA-054 shared multi-worker and restart-safe spending enforcement, actual billing, and mutation through unsafe access to private internals remain unresolved. No real model was used. Commit pending.


## FA-095 - HIGH: worker could consume while bootstrap scheduling later failed

**Source-confirmed; real-service reproduction NOT RUN.** `bootstrapWorker` in `apps/worker/src/main.ts` previously constructed the BullMQ worker before awaiting the required reconciliation, remediation and maintenance schedules. `createWorker` passes no `autorun` override, and installed BullMQ 5.81.5 defaults `autorun` to true and calls `run()` in its constructor. Consequently a queued job could start before a later scheduling failure caused bootstrap to fail and close the consumer. This is an ordering risk; an actual job executing during a failed boot has not been demonstrated. The worker now awaits scheduling before creating its consumer, via `startScheduledConsumer`. Unit fixtures verify that the start callback is not invoked after a scheduling failure and runs after successful scheduling. Seven worker tests passed, typecheck and lint passed. Earlier schedule registrations can persist if a later registration fails, and other workers may consume them; the change does not make scheduling atomic, resolve signal handling after consumer creation, or prove real Redis behavior. Full bootstrap integration is NOT RUN. Commit pending.


## FA-096 - HIGH: knowledge retrieval ran before project-scope refusal

**Confirmed in an offline fixture.** In `packages/runtime/src/executor.ts`, executor-level `retrieveRunContext` ran before `checkRecordedScope`. A run denied by the configured project authorizer still called the memory port and could emit retrieved item IDs to its event log. Before the fix, the new regression exited 1 with one failure: the denied fixture invoked retrieval once. The loop stopped at the authorization case; the recorded-scope mismatch was not separately reproduced before the fix. No actual private project, real database or model was accessed. The executor now checks configured authorization and the recorded product first; the updated suite covers both refusals and the matching-scope success order. Runtime executor suite: 58 passed; typecheck and targeted lint passed. This is not complete project isolation: authorization remains optional, stage-level checks and store enforcement have their own boundaries, and concurrent ownership changes after the check are not fenced. Commit pending.

## FA-097 - HIGH: services can apply migrations before the worker drain guard

**Source-confirmed rollout risk, real mixed-version reproduction NOT RUN.** Worker `apps/worker/src/main.ts` calls `runMigrations` before `enforceDrain`; `apps/api/src/main.ts` and `apps/orchestrator/src/main.ts` also run migrations at startup. Migration `0021_stage_effect_epoch_guard` rejects writes from an older effect-ledger client, so applying it while older workers are active can affect them before the new worker has checked whether the queue is drained. A refused worker boot does not roll back already committed migrations. Existing deployment instructions require draining before migration, but the startup guard alone does not enforce that ordering across all migration callers. Proposed work: design a coordinated pre-migration gate or release protocol covering every migration entry point; test against isolated pre-migration PostgreSQL and Redis with a real old worker, without changing production databases. Do not simply move the worker-only check: the epoch store depends on migrations and other services can migrate. No such integration test or production failure has been demonstrated. Status OPEN.

**Preflight mitigation at `7cebaf2`:** the shared migrator checks, before applying migrations, whether an existing `stage_effect` table lacks recorded migration `0021`. It refuses unless the caller supplies the drain attestation; current API, orchestrator and worker map `MIGRATION_EFFECT_EPOCH_DRAINED=1` to that option. A rolled-back isolated PostgreSQL fixture tested refusal, attested application, repeated startup, no-effect-table preflight and an effect table without migration history. The full fresh migration chain, actual Redis and mixed-version services were not tested. This is an operator statement, not an automatic drain or fence: an old worker or old migration runner can restart or bypass it, and an incorrect or stale attestation defeats it. A partially initialized fresh database with an effect table can also require attestation. FA-097 remains OPEN.

**Worker bootstrap follow-up at `3ad6128`:** an actual `bootstrapWorker` call against a uniquely created isolated PostgreSQL schema containing an unguarded `stage_effect` table refused with the preflight error before attempting its intentionally unavailable Redis endpoint. It did not create `schema_migrations`; the fixture's own schema was removed. This does not test successful startup, API/orchestrator bootstraps, the full migration chain, actual Redis or a live old worker. FA-097 remains OPEN.

**API and orchestrator follow-up at `565d90e`:** isolated PostgreSQL tests invoked the actual API and orchestrator bootstraps against separately created unguarded effect tables without attestation. Both refused with the preflight error and did not create `schema_migrations`; each removed only its own generated schema. No Redis or model call occurred. Successful startup, full migrations and mixed-version rollout remain untested; FA-097 remains OPEN.


## FA-098 - HIGH: a stalled kill-switch read leaves a permissive snapshot active

**Confirmed with an in-memory fake store and fake clock.** `apps/worker/src/kill-switches.ts` previously changed to a global stop only after a rejected read. A `list()` promise that never settled left the previous permissive snapshot active and a per-run refresh waiting indefinitely. The focused pre-fix regression exited 1: its refresh had not finished after 5,001 ms. No real PostgreSQL outage or unauthorized action was demonstrated. The snapshot now starts closed, uses a five-second read deadline, immediately installs a global stop on timeout, ignores results from reads started before a timeout, and refuses to launch further reads while timed-out requests remain outstanding. After all outstanding reads settle, a later fresh successful read can reopen the snapshot. Fake-timer tests cover timeout, late responses, overlapping reads, recovery and missing source; adjacent processor/startup tests also passed. The timeout does not cancel a database query or interrupt already-running effects. If a database promise never settles, this worker remains closed until restart; policy availability can be reduced by a slow read. Multiple reads may already be in flight before the first deadline. Real database stalls, process shutdown behavior, and distributed kill-switch propagation remain unverified. See `PROGRESS.md`; commit pending.


**FA-098 verification update:** A gated integration test used the dedicated PostgreSQL fixture on loopback 55435, a connection-local temporary `kill_switch` table, the real PostgreSQL kill-switch store and a controlled `pg_sleep(6)` before a store read. It passed the timeout, suppressed-repeat, late-result and fresh-read checks. This simulates a slow database operation; it does not demonstrate a network partition or automatic cancellation of the original query. The fixture was stopped and retained. See `PROGRESS.md`.


## FA-099 - MEDIUM: worker accepted mismatched queue and request IDs

**Confirmed with an in-memory processor fixture.** `apps/worker/src/index.ts` previously invoked the executor with `data.request` without comparing `request.runId` to the queue envelope `data.runId`. The pre-fix regression resolved successfully rather than rejecting one mismatch; no actual queue or victim run was used. The worker now rejects this mismatch before its refresh hook or executor. The processor, pending-dispatch and main suites passed 14 tests; typecheck and targeted lint passed. Named maintenance jobs are handled before this check as before. This is an envelope consistency check only: an attacker or corrupt writer able to change both IDs and other fields can still supply a consistent but forged payload. It does not authenticate Redis, bind a request to the durable intent, fence duplicate workers, or establish exactly-once execution. Real Redis integration remains NOT RUN. Commit pending.

## FA-100 - HIGH: queued run payload is not bound to durable intent at execution

**Source-confirmed risk; real Redis exploit NOT RUN.** `apps/worker/src/index.ts` passes the payload request to the executor; the new FA-099 check only compares its ID to the envelope. `packages/runtime/src/executor.ts` starts the run before comparing its product with the recorded scope, and a scope refusal finishes the run as failed. `packages/memory/src/run-store.ts` permits `start` on pending/running rows and clears the stored dispatch request; neither start nor the executor verifies the full queued payload against the recorded fingerprint. A party able to insert or modify queue messages may therefore cause incorrect state transitions or supply altered fields for a matching run ID, subject to the existing project, policy and handler checks. The separate `matchesDispatchRequest` supports submission idempotency but is not used as an execution-bound identity check. Its JSON.stringify fingerprint must be evaluated carefully against PostgreSQL JSONB key ordering, legacy null fields and retries before reuse. A robust fix needs atomic identity binding before state mutation, explicit treatment of historic runs and concurrent retries, and service-backed tests; do not treat envelope-ID equality as a fix. No production queue, actual cross-project access or concurrent worker exploit was tested. Status OPEN.


**FA-100 verification update:** An isolated PostgreSQL temporary-table fixture passed an altered same-ID request through the real worker processor and `PostgresRunStore` with a fake allowed policy and fake handler. The altered handler ran once, the temporary run became `succeeded`, and its retained dispatch payload was cleared. This demonstrates the path under a forged-delivery precondition; no Redis, production data or external effect was involved. The envelope consistency fix does not prevent this. FA-100 remains OPEN.

**2026-11-06 preparation:** `PostgresRunStore.startBound` now offers an atomic SQL update that requires the retained JSONB request, configured queue and an uncanceled nonterminal row to match; it retains the request for retry identity. A gated isolated PostgreSQL temporary-table test exercised normal and reordered requests, altered payloads, wrong queue, repeat starts, terminal, missing, cancellation and legacy cases. It did not exercise separate-session concurrency, Redis or actual worker execution. This primitive is **not wired into the worker**: cancellation handling, legacy policy, payload retention/cleanup, rollout and the whole execution boundary remain unresolved. Its refusal deliberately does not distinguish missing, canceled, legacy and mismatched rows. Identical deliveries can both start; it is not a lease. FA-100 remains OPEN.

**Concurrency and cancellation update:** A gated PostgreSQL test used two connections and an observer in a uniquely created fixture schema. It held the row lock while changing either the stored intent or cancellation flag, observed the bound start blocked, then committed the change. After the latest change, the altered intent is refused and remains pending; a matching pending cancellation atomically becomes `canceled`. A matching running cancellation is refused without closing that run. The test dropped only its own generated schema. This verifies these guarded-update cases, not concurrent identical deliveries, event-log atomicity, lost responses, Redis, the executor's pre-start cancellation path or mixed-version rollout. The primitive remains unwired and FA-100 remains OPEN.

**Cancellation audit update:** The prepared `startBound` operation now uses one transaction for the verified pending cancellation and its chained `run.canceled` event. An isolated PostgreSQL fixture forced the event insert to fail and observed the pending status restored; after the constraint was removed, retry produced one canceled state and one event, and another delivery was refused. The separate-session cancellation race also produced one event. This does not validate the complete production migration, chain history, mixed versions or the existing worker path; the primitive remains unwired and FA-100 remains OPEN.

**Executor preparation:** `RunExecutor` now supports an optional injected bound-start callback before its legacy cancellation read or start. A refusal throws without changing the named run; a bound cancellation returns without appending a duplicate event; an accepted delivery proceeds without a second start. A temporary-table PostgreSQL fixture connected this opt-in callback to the real worker processor and store, using fake policy, event sink and handler: an altered request was refused with the row pending, a matching request ran once, and a matching canceled request produced one durable cancellation event without the handler. No real Redis, bootstrap, concurrent worker or sandbox was used. Default production worker bootstrap does not configure the callback, so FA-100 remains OPEN.

**Identical-delivery fixture:** A subsequent isolated PostgreSQL test ran two processors concurrently with the bound callback and real `PostgresEffectLedger`, holding the first fake stage body open while the second reached its claim. The second delivery deferred, the body ran once, the run stayed running until the first finished, and the effect row was marked applied. This used separate database connections and a minimal fixture `stage_effect` table, without the production epoch trigger, Redis, Docker or real external effects. It demonstrates one overlap case, not exactly-once effects, crash recovery, a lease, or actual worker bootstrap. The bound path remains disabled and FA-100 remains OPEN.

**Interrupted-attempt fixture:** The same isolated fixture subsequently started a separate executor process with the opt-in bound callback, waited for its fake handler after the real PostgreSQL effect claim, and terminated that fixture process. A retry through the processor deferred without running its fake handler; the run stayed `running` and its effect claim remained unapplied. The unique fixture schema lacked the production epoch trigger; no Redis, BullMQ worker, Docker, model or external effect was involved. This is conservative deferral, not automatic recovery or proof that an external effect did not occur. Worker bootstrap still does not enable the bound path; FA-100 remains OPEN.

**Experimental worker opt-in:** `WORKER_DELIVERY_IDENTITY=strict` now installs the bound callback in worker bootstrap using the configured worker queue; `legacy` remains the default and continues to leave the vulnerability open. Invalid modes and an empty strict queue are rejected before connecting. The strict adapter was exercised through a PostgreSQL-backed processor fixture, and configuration tests passed; actual BullMQ worker bootstrap and Redis were not run. Strict mode refuses unverifiable legacy or canceled-running deliveries and retains request contents in PostgreSQL, including after terminal state; no cleanup policy is implemented. Older workers can bypass the check. This opt-in is not production validation, and FA-100 remains OPEN.

## FA-101 - MEDIUM: pending dispatch identity breaks after JSONB key reordering

**Confirmed using isolated PostgreSQL.** `PostgresRunStore.matchesDispatchRequest` hashed raw `JSON.stringify` output, whereas a pending request read back from `jsonb` can have a different object-key order. A synthetic request matched before round trip but not after; the gated pre-fix integration regression failed. Pending identity now compares the stored JSONB value, while rows whose dispatch payload has been cleared retain the old serialized-fingerprint fallback. The regression also checks changed actor/stages, wrong queue, a stored payload conflicting with its stale fingerprint, and original-serialization matching after start. This improves submission idempotency only; it does not bind queue deliveries to durable intent or address FA-100. Existing running or historical rows without a retained payload still cannot be matched reliably after reordered serialization. Isolated PostgreSQL test passed; Redis, concurrent workers and real application flows were not tested. Commit pending.


**FA-097 verification update:** On the dedicated loopback PostgreSQL fixture, a gated test created a uniquely named schema within an outer transaction, pre-marked all migrations except `0021`, and ran the real migrator and migration SQL with its per-migration transaction commands adapted to savepoints. An unattested old-style write succeeded before the migration and was refused afterward. The outer transaction rolled back the schema, tables and trigger. This confirms the version incompatibility of that migration in isolation, not that an actual old worker, queue or full migration chain was exercised. The pre-migration drain problem remains OPEN.
## FA-102 - MEDIUM: concurrent memory feedback loses updates

- Status: FIXED for concurrent feedback; other whole-record writers remain a risk. Base commit `9b19867`.
- Component: `packages/memory/src/governor.ts` feedback and `packages/memory/src/knowledge-store.ts`.
- Reproduction: two concurrent successful feedback calls for an item with score 0.5. Before the fix, the targeted in-memory regression produced 0.6 instead of 0.7 (exit 1).
- Cause: each call fetched a snapshot, calculated a score, and saved the entire stale item. This could also overwrite unrelated changes or resurrect a deleted row.
- Fix: feedback is applied at the store boundary; PostgreSQL locks the selected rows in a stable order inside a transaction, calculates against current scores and updates only score and scope. The in-memory implementation likewise updates current items synchronously.
- Verification: 30 targeted in-memory tests passed; an isolated two-connection PostgreSQL test passed with 0.7 and a retained unrelated column. Package no-emit typecheck and targeted lint passed. The database test uses a dedicated fixture schema, not the full application or migrations.
- Risk and limitations: row locks can delay overlapping feedback; full-row writes elsewhere can still overwrite a newer feedback value. Authorization of feedback IDs is unchanged. Custom implementations of `MemoryGovernorStore` must implement the new method. No production data was used. Commit: see commit containing this entry.

## FA-103 - MEDIUM: promotion overwrites newer memory feedback

- Status: FIXED for the demonstrated interleaving; base `ce15dd2`. Component: `packages/memory/src/governor.ts` and `knowledge-store.ts`.
- Reproduction: retain a promotion snapshot at score 0.5, apply successful feedback to reach 0.6, then promote the snapshot. The pre-fix in-memory regression exited 1: promotion restored 0.5.
- Cause: promotion upserted the whole old item, including score and evidence; an old snapshot could also recreate a deleted row.
- Fix: apply only promotion-owned fields and require the original status, layer and content hash to match. Return the current stored record and reject changed or deleted items. This avoids overwriting newer score, scope, evidence and other unrelated fields.
- Verification: 32 targeted in-memory tests passed. A dedicated PostgreSQL fixture test with temporary tables passed for the feedback interleaving, stale status and deletion. Package no-emit typecheck and targeted lint passed. See PROGRESS for commands and commit context.
- Remaining limitations at this fix: promotion decisions and approvals were not revalidated against concurrently changing evidence, confidence or scope; see the subsequent FA-104 mitigation. Direct `saveItem` remains a whole-record upsert. Custom store implementations must implement the new method. No full application or production test was run. Commit: see commit containing this entry.

## FA-104 - HIGH: promotion can use stale scope and approval evidence

- Status: FIXED for the decision inputs listed below; base `252018f`. Component: `packages/memory/src/governor.ts` and `knowledge-store.ts`.
- Reproduction: read a reusable project-knowledge item, change its stored scope to `project`, and promote the stale snapshot to `global_candidate` with reproducibility asserted. Before the fix, the in-memory regression resolved as a global candidate with project scope instead of refusing. One test failed; no production data was used.
- Cause: promotion compared status, layer and content hash, but omitted scope and other fields read during evaluation or displayed as approval evidence. The caller also retained a mutable reference during an approval wait.
- Fix: snapshot the caller's item before evaluation; at the store boundary compare status, layer, content identity, scope, confidence, project ownership, provenance and evidence before writing. PostgreSQL locks the row before reading and comparing evidence, and feedback score changes do not invalidate the decision.
- Verification: 34 targeted in-memory tests passed, including a changed-provenance approval wait; the isolated PostgreSQL temporary-table test passed scope and evidence change refusals and unchanged feedback preservation. Package typecheck and targeted lint passed. See PROGRESS for commands.
- Limitations: PostgreSQL evidence coordination assumes other writers lock the parent row before changing evidence; arbitrary SQL writers can bypass that convention. Caller-supplied promotion signals are not independently authenticated or bound to durable evidence; retried approvals and other mutable attributes require further audit. No real approval service, concurrent PostgreSQL evidence writer or end-to-end execution was tested. Commit: see commit containing this entry.

## FA-105 - MEDIUM: duplicate projects and invalid counts satisfy promotion requirements

- Status: FIXED for the demonstrated input validation; base `fa295be`. Component: `packages/memory/src/lifecycle.ts`, `evaluateGlobalKnowledge` and `evaluateProjectPromotion`.
- Reproduction: a global candidate supplied two copies of `p1`, whitespace variations of `p1`, or `p1` plus a blank project, with otherwise sufficient signals. Each was accepted despite the two-distinct-project requirement. `NaN`, infinity and a fractional value were also accepted as global independent-observation counts. Two targeted pre-fix Vitest commands each exited 1 with three failing cases; fixtures were entirely in memory.
- Cause: the implementation used array length and a less-than comparison, without checking uniqueness or integer validity.
- Fix: count distinct trimmed nonempty project identifiers, and require independent-observation counts to be safe integers when used for corroboration or global promotion. Project IDs remain case-sensitive. The separate authoritative-support alternative is unchanged.
- Verification: lifecycle and governor suites passed 49 tests; package typecheck and targeted lint passed. Existing tests cover two distinct projects and the authoritative-support alternative. No persisted data, real approvals or model calls were involved.
- Remaining limitations: project names, observation counts and authoritative support are still caller-supplied claims; uniqueness does not prove independent observations or authenticity. Whitespace trimming may reject IDs differing only in leading or trailing whitespace. Commit: see commit containing this entry.

## FA-106 - HIGH: reviewer denial can trigger an unguarded verifier

- Status: FIXED for the orchestrator fallback path; base `3dfac3c`. Component: `packages/agent-runtime/src/orchestrator.ts`, `requestReview`.
- Reproduction: allow a synthetic producer dispatch, deny the reviewer's `artifact:review` policy binding, and count calls to a fake verifier. The pre-fix targeted test exited 1: the verifier was invoked 12 times after the denial, although the review was ultimately rejected. A verifier can be model-backed; the fixture made no provider calls and demonstrates no actual charge or exfiltration.
- Cause: all review dispatch errors and missing scores fell through to a self-verifier without a policy check. Its score could never make the review acceptable because self-review is explicitly non-independent.
- Fix: refuse an unavailable or denied review with score zero and its failure reason, without invoking the unguarded verifier. The diagnostic fallback score is no longer produced; the constructor parameter remains for compatibility. A valid independent review is unchanged.
- Verification: offline review, policy, cancellation and wiring suites passed 38 tests; package typecheck and targeted lint passed. See PROGRESS for commands.
- Remaining limitations: custom code can invoke a verifier directly; this change does not establish policy enforcement for every model/tool route, provider billing, or a real application execution. No live model, real policy service or Redis was used. Commit: see commit containing this entry.

## FA-107 - HIGH: independent reviewer receives metadata but not the artifact

- Status: FIXED for the mesh handoff; base `e2a6f31`. Component: `packages/agent-runtime/src/orchestrator.ts`, `requestReview`.
- Reproduction: a synthetic producer returns `{ implementation: 'fixture implementation' }` and a fake independent reviewer scores it. The pre-fix targeted regression exited 1: the reviewer received only `artifactId` and `kind`, yet the stage was accepted. No real model or code execution was used.
- Cause: the review dispatch did not carry the produced content, and the mesh passes that payload directly to the worker.
- Fix: send a structured clone of the produced content along with the ID and kind, and refuse absent or uncloneable content. Mutation of the clone cannot alter the original artifact. The default reviewer card's input description now reflects the payload.
- Verification: 45 offline agent-runtime tests passed, including content delivery, reviewer mutation isolation and uncloneable refusal; typecheck and targeted lint passed. See PROGRESS for commands.
- Remaining limitations: receiving content does not establish that a reviewer reads it, has the original requirements, applies correct criteria or uses authorized tools. Custom reviewers can expose content externally; their policy and transport boundaries must be enforced separately. The clone is not size-bounded. The orchestrator helper's default fixed-score placeholder is a separate issue under review and is not used by the documented worker startup. No real model or end-to-end run was tested. Commit: see commit containing this entry.

## FA-108 - HIGH: simulated default roster could report successful review

- Status: FIXED for the `buildAgentExecutor` default; base `916b17f`. Component: `apps/orchestrator/src/index.ts`, `buildAgentExecutor`.
- Reproduction: execute a capable stage through the helper with no supplied worker or mesh and in-memory dependencies. The pre-fix regression exited 1 because it returned `succeeded`; the worker only echoed data and its reviewer returned a fixed score. Repository caller search found tests using this helper, not the documented service bootstrap; no real deployment was demonstrated to use it.
- Cause: the placeholder fabricated a passing review score without examining work.
- Fix: the default uses the labeled `simulated` echo worker and supplies no score. An unavailable review is rejected; successful mesh execution needs a caller-supplied worker or mesh. Existing simulated-score tests now explicitly inject a fake worker. `verifierScore` remains accepted for API compatibility but no longer creates a default passing score.
- Verification: after rebuilding the local agent-runtime package, six orchestrator helper and adjacent tests passed; package typecheck and targeted lint passed. See PROGRESS for commands.
- Remaining limitations: an explicitly supplied worker can still return an arbitrary passing score or ignore artifact content. This is not a real-model demonstration or proof of review quality. The separate real worker execution path and its own verification are unaffected. Commit: see commit containing this entry.

## FA-109 - HIGH: invalid reviewer scores and thresholds can accept a stage

- Status: FIXED at the mesh review boundary; base `be58306`. Component: `packages/agent-runtime/src/orchestrator.ts`, constructor and `extractScore`.
- Reproduction: synthetic reviewers return infinity or 1.1; both were accepted. NaN and -0.1 were retained as invalid result scores. The constructor also accepted NaN, infinity, -0.1 and 1.1 as thresholds. The targeted pre-fix in-memory regression exited 1 with eight failures; no provider was used.
- Cause: the code checked only that the reviewer value was a number, and did not validate or copy the configured acceptance threshold.
- Fix: refuse non-finite and out-of-range scores, validate thresholds in [0,1] at construction and copy the caller's policy. Invalid scores yield a refused review with zero score.
- Verification: 49 offline orchestrator, policy, cancellation and wiring tests passed, including a caller-mutation regression; package typecheck and targeted lint passed. See PROGRESS.
- Limitations: a valid in-range score can still be fabricated or based on poor review. At this fix the reviewer did not receive the original task; see the subsequent FA-110 mitigation. Custom implementations outside this path remain unverified. No real model or live workflow was exercised. Commit: see commit containing this entry.

## FA-110 - HIGH: reviewer receives no original task

- Status: FIXED for delivery of the caller's stage payload; base `929449e`. Component: `packages/agent-runtime/src/orchestrator.ts`, `runStage` and `requestReview`.
- Reproduction: a synthetic stage requests an original requirement and its producer mutates the input. The fake reviewer gets artifact content but no task; the targeted pre-fix regression exited 1. No real model was involved.
- Cause: review dispatch included the produced content but not the original task. A reviewer therefore lacked the original context needed to compare work against the request.
- Fix: snapshot stage payload before asynchronous work; pass a separate copy to the producer, and send the original task snapshot alongside artifact content to the reviewer. Refuse a review with no original task or uncloneable content. Token charging uses the same original snapshot. The card description reflects the new payload.
- Verification: 56 offline agent-runtime tests and six orchestrator helper tests passed; agent-runtime and orchestrator typechecks and targeted lint passed. A mutation fixture verifies the original task survives producer modification. See PROGRESS for commands.
- Remaining limitations: an empty task object is accepted and may lack meaningful requirements; no test proves a reviewer actually reads or follows its task. Custom reviewers may transmit task or artifact content outside authorized boundaries. Payload cloning is not size-bounded. The reviewer now receives task data it did not previously receive; operators must authorize that recipient and transport. No real provider, full application or external side effect was tested. Commit: see commit containing this entry.

## FA-111 - HIGH: empty acceptance results can be reported as successful verification

- Status: FIXED at the agent-path acceptance boundary; base `3b591ca`. Component: `packages/runtime/src/agent-path.ts`, `runChecks`.
- Reproduction: use a passing fake build check and an acceptance adapter returning an empty array. Before the fix, both the test handler and code handler resolved successfully; the code detail claimed one passed check and accepted review. The targeted offline regression exited 1 with two failures. The built-in worker `SandboxAcceptance` already emits a skipped result when no cases are configured; this reproduction used a custom fake adapter, not a demonstrated built-in worker failure.
- Cause: the combined summary required at least one passing check overall but did not require any acceptance result.
- Fix: add an explicit skipped acceptance result when the adapter returns no cases, so an otherwise passing build cannot satisfy acceptance. No required check was removed or relaxed.
- Verification: the offline runtime agent-path suite passed 130 tests and the worker adapter suite passed 64; runtime and worker no-emit typechecks and targeted runtime lint passed. See PROGRESS for commands.
- Limitations: a dishonest or faulty adapter can still fabricate a passing case; no test proves acceptance tests are independent of the generated code. No real sandbox, model, queue or database was used. Commit: see commit containing this entry.

## FA-112 - HIGH: restored candidate can reuse verification from a different workspace

- Status: FIXED for the two candidate-restoration paths; base `df027ab`. Component: `packages/runtime/src/agent-path.ts`, `nextCandidate` and revision-bound fallback.
- Reproduction: an offline acceptance fixture creates a file while checking the first candidate, then a later truncated revision causes the workspace to be restored and the candidate's own files replayed. The generated file disappears. Before the fix, the targeted regression exited 1: the handler accepted the restored candidate using its earlier passing evidence without calling acceptance again. No real sandbox or provider was used.
- Cause: the implementation assumed baseline restore plus candidate-file replay reproduced the entire checked workspace, overlooking changes made by checks or installs.
- Fix: rerun required checks and acceptance after both restoration paths before any review or success. Preserve the earlier advisory QA failure as explicitly historical context while using the new result as current evidence. This can run installs and checks more than once.
- Verification: 132 offline runtime agent-path tests passed, including both restoration branches; 64 worker adapter tests passed after rebuilding runtime. Runtime and worker no-emit typechecks and targeted runtime lint passed. See PROGRESS for the initial diagnostic failure and commands.
- Limitations: checks themselves can still mutate the workspace; rerunning them does not establish immutable artifacts or prevent changes after verification. Real containers, external effects, model calls and full workflow execution were not tested. Commit: see commit containing this entry.

## FA-113 - BLOCKER: explicit reviewer rejection could be converted to acceptance

- Status: FIXED for the agent-path review parser; base `841cf22`. Component: `packages/runtime/src/agent-path.ts`, `parseVerdict` and `review`.
- Reproduction: a fake reviewer returns `{ accepted: false, findings: [] }` after passing fake checks. Before the fix the parser returned accepted and the code handler resolved with `review accepted (a rejection that cited no requirement was not upheld)`. The targeted offline regression exited 1 with two failures. No real model or external effect was used.
- Cause: a benchmark-calibrated citation filter derived acceptance solely from retained blocking findings, overriding the reviewer's explicit `accepted: false`. It also ignored some malformed findings and could demote reported blocking findings.
- Fix: explicit rejections and any reported blocking finding prevent acceptance, even when the citation is missing or a catch-all is classified as advisory for presentation. Missing or malformed findings fail closed. A valid accepted verdict still requires no blocking finding. The old catch-all option no longer overrides a rejection; this changes the experimental policy and current results must not be treated as directly comparable with earlier runs.
- Verification: 138 offline runtime agent-path tests passed, including parser, code-handler and malformed-output regressions; 64 worker adapter tests passed after rebuilding runtime. Runtime and worker typechecks, runtime build and targeted runtime lint passed. See PROGRESS.
- Limitations: a reviewer can still incorrectly accept faulty work, tests can be inadequate, and external controls are not proved. This does not establish a real end-to-end run or evaluate the change on held-out tasks. Historical benchmark evidence is unchanged. Commit: see commit containing this entry.

## FA-114 - HIGH: verification can change previously checked files

- Status: PARTIALLY MITIGATED, not a workspace integrity boundary; base `95bfc77`. Component: `packages/runtime/src/agent-path.ts`, `runChecks`.
- Reproduction: a fake build succeeds, then a fake acceptance adapter rewrites the existing candidate source and returns pass. Before the fix, the code handler returned success and accepted review. The targeted offline regression exited 1. Sandbox checks use writable workspace mounts in the implementation; no real container or malicious command was run.
- Cause: results were aggregated without comparing the workspace before and after verification.
- Mitigation: after any install, snapshot visible existing files; after required checks and optional QA, mark verification failed if any of those files is changed or removed. New files are allowed so builds can generate output. A check that intentionally rewrites an existing generated file will now fail verification; this compatibility impact is not yet assessed in real builds.
- Verification: 142 offline runtime agent-path tests passed, including acceptance, build and QA mutation and new-output fixtures; 64 worker adapter tests passed after runtime rebuild. Runtime and worker no-emit typechecks and targeted runtime lint passed. See PROGRESS.
- Remaining limitations: the snapshot excludes `node_modules`, symlinks and other non-regular files, reads as UTF-8, and is not atomic. It does not detect new files, changes reverted before the end snapshot, changes after the check or binary changes with identical decoded text. Installs run before the snapshot and may mutate files. Later-stage evidence reuse was subsequently partially mitigated in FA-115. Reading the tree adds time and memory. No Docker, real model, full application or independent acceptance test was run. Commit: see commit containing this entry.

## FA-115 - HIGH: later stages reuse verification after workspace changes

- Status: PARTIALLY MITIGATED for visible workspace files; base `365291f`. Component: `packages/runtime/src/agent-path.ts`, code, test and review handlers.
- Reproduction: after fake code and checks pass, change a candidate file, then invoke the test or review stage. Before the fix both returned success from cached evidence; the targeted offline regression exited 1 with two failures. No real workspace or external service was touched.
- Cause: the in-memory session retained test evidence and the reviewer verdict without checking that the workspace still matched the checked candidate.
- Mitigation: retain a visible-file snapshot after passing checks, compare it before review, after the reviewer call, before code-stage success and before reusing evidence or verdict in later stages. Refuse stale evidence. Tests cover modified and newly added visible files between stages and changes during the reviewer call.
- Verification: 147 offline runtime agent-path tests and 64 worker adapter tests passed; runtime and worker no-emit typechecks, runtime build and targeted runtime lint passed. See PROGRESS.
- Limitations: the snapshot shares FA-114's UTF-8, excluded-path and non-atomic limitations; changes reverted between reads or made after the final comparison are not fenced. Process restart does not persist this snapshot. Memory feedback is advisory and can run before the final comparison. This adds full-tree reads and has not been measured on large workspaces. No real container, provider, queue or end-to-end workflow was tested. Commit: see commit containing this entry.

## FA-116 - HIGH: late success after cancellation can be recorded as completed

- Status: FIXED for observed executor and agent-path boundaries; base `79a734a`. Components: `packages/runtime/src/executor.ts` and `agent-path.ts`.
- Reproduction: an in-memory handler waits for its cancellation signal, then resolves with a success value. Before the fix the targeted executor test returned run status `canceled` rather than the expected `unresolved`; source inspection shows the late return proceeds through stage completion. Separately, a fake coder aborts the stage and returns a candidate; before the fix the code handler still wrote it, ran fake checks and returned success. Both targeted tests exited 1. No real provider, container or production data was used.
- Cause: the executor checked the signal only when the handler threw, and the agent path forwarded abort signals without consistently rechecking after a dependency returned or before further effects.
- Fix: reject a handler's late return after abort, leaving the effect claim unresolved; agent-path entry, policy-guarded effects and model/sandbox/acceptance completion boundaries now refuse further work after the stage signal aborts. Cached test and review results are refused for an already aborted stage.
- Verification: 216 offline runtime tests and 71 worker adapter/processor tests passed; runtime and worker typechecks, runtime build and targeted runtime lint passed. See PROGRESS for commands.
- Limitations: an uncooperative call that never settles is not forcibly terminated by these guards; a write or external effect already in flight may still complete. The guarantee starts when this worker observes cancellation, not when an operator requests it; failed or stalled cancellation polling can delay observation. FA-117 subsequently added a monitoring watchdog and FA-118 bounded how long the executor waits after abort. The path's shared stage-signal handling and real provider/container cancellation remain unverified. Commit: see commit containing this entry.

## FA-117 - HIGH: stalled cancellation-state reads leave a stage unmonitored indefinitely

- Status: PARTIALLY MITIGATED; base `894570a`. Components: `packages/runtime/src/cancellation.ts` and `executor.ts`.
- Reproduction: an in-memory cancellation read never resolves. With a fake clock advanced 5.5 seconds, the pre-fix source was still live and would start no further poll; the targeted regression exited 1. No real PostgreSQL outage or external effect was involved.
- Cause: a single outstanding read holds the non-overlap flag indefinitely. Repeated failures likewise never interrupted a long-running stage, and the production executor did not install the optional poll-error reporter.
- Mitigation: a five-second watchdog aborts the stage when no successful cancellation-state read occurs; a distinct monitoring error is reported as unresolved, not as an operator cancellation. Late poll results after stop are ignored. Transient failures followed by a successful read remain tolerated. This intentionally trades availability for a bounded period of unmonitored execution.
- Verification: 220 offline runtime tests passed, including stalled and repeatedly failed reads, a late poll and executor status. A separate gated PostgreSQL test with a connection-local temporary table and `pg_sleep(6)` before the real store read passed; the late result did not replace the monitoring error. Runtime build, worker typecheck and targeted lint passed. The fixture cluster was identified and stopped. `verify:db --self-test` passed only its synthetic skip-detection check. See PROGRESS for commands.
- Limitations: the underlying database query is not canceled and can retain resources; a handler ignoring its abort signal may continue or hang. FA-118 subsequently bounded the executor's wait, but cannot terminate that handler. The watchdog depends on a responsive Node event loop and is not a hard wall-clock or provider-billing guarantee. Real network partitions, multiple workers, production infrastructure and the full workflow were not tested. Commit: see commit containing this entry.

## FA-118 - HIGH: an abort-ignoring stage can keep the executor waiting indefinitely

- Status: PARTIALLY MITIGATED; base `4ae54e6`. Component: `packages/runtime/src/executor.ts`.
- Reproduction: a fake stage starts and never settles after the run is canceled. Before the fix, advancing a fake clock 21 seconds left the executor pending; the targeted test exited 1. No real handler, process or container was used.
- Cause: the executor forwarded an abort signal but awaited the handler indefinitely if it ignored the signal.
- Mitigation: allow 20 seconds after abort for the handler to settle and clean up, then stop waiting and record the stage unresolved with its effect claim held. Late success or rejection cannot complete the claim. The grace exceeds the Docker runner's configured 15-second cleanup deadline, but the executor cannot verify cleanup actually happened. The event now says the handler may still be running.
- Verification: 222 offline runtime tests passed, including uncooperative and cooperative-cleanup fixtures; 71 worker adapter/processor tests passed after a runtime rebuild. Runtime and worker typechecks and targeted runtime lint passed. See PROGRESS. The first lint attempt failed on a non-Error promise rejection and passed after correction.
- Limitations: the underlying handler, external call or container is not forcibly stopped; it can still apply effects after the run becomes unresolved. The retained effect claim is not a provider-side idempotency fence. The grace and monitoring watchdog require a responsive event loop, and subsequent database or event-log writes can still block. No actual container cleanup, real provider, Redis, PostgreSQL or end-to-end workflow was tested. Commit: see commit containing this entry.

## FA-119 - HIGH: duplicate stage keys can produce false success

- Status: mitigated on audited submission and execution paths; base `d61aea1`. The executor's effect identity uses the stage key, so two stages with the same key can cause the second to be treated as a replay of the first. A pre-fix in-memory reproduction returned success while only the first of two differently parameterized handlers ran.
- Fix: reject empty, oversized, blank-keyed or duplicate-keyed stage lists before submission or execution. An invalid delivery is rejected before touching run state; an invalid persisted pending request remains pending for operator investigation. This is intentionally fail-closed, not automatic repair. Regression tests cover contracts, API, producer, dispatcher, executor, processor, and an isolated PostgreSQL temporary-table fixture.
- Verification: affected-package uncached combined build/typecheck/test passed, with service suites skipped as detailed in PROGRESS. The gated PostgreSQL temporary-table test passed separately on the final batch. No Redis, real model, or real sandbox was exercised. Queue payload binding to durable intent remains open (FA-100); this change does not authenticate a valid forged request. Commit: see commit containing this entry.

## FA-120 - HIGH: agent stages can silently use different task specifications or lose session state

- Status: mitigated for the worker agent-path adapter; base `d61aea1`. `apps/worker/src/agent-path.ts` cached the first stage's specification and silently ignored changes on later stages. Its bounded cache could also evict an active session, including while its plan was still running, and later recreate a path without the prior plan.
- Fix: require the same nonempty spec on each stage; propagate prior successful stage keys from the executor; reject a later stage as unresolved if a required in-memory session or its completion marker is missing. A stage finishing after its abort does not record a successful session marker. The eviction regression exercises 256 intervening fake runs while a plan is held open.
- Verification: affected-package uncached combined build/typecheck/test and targeted lint passed; see PROGRESS. Fake models and in-memory stages are not live integration evidence.
- Limitations: lost sessions are not reconstructed or automatically recovered; callers outside the updated executor must supply prior-stage information to obtain this check. In-flight effects cannot be forcibly stopped, and in-memory spec consistency does not bind queue contents to the durable intent (FA-100). No real model, Redis, or sandbox was exercised. Commit: see commit containing this entry.

## FA-121 - HIGH: concurrent worker stages share mutable agent-session state

- Status: locally mitigated; base `69a508a`. Source inspection shows that `buildAgentPath` keeps the stage abort signal, approval context, fence token, and session state in a shared closure. Concurrent invocations for the same cached run could overwrite one another's stage context. A real duplicate queue delivery producing this race has not been demonstrated.
- Fix: the worker's agent-path adapter refuses a second in-flight stage for the same run as unresolved, and keeps the guard until the first handler and decline recording settle. The guard is separate from the evictable session cache. A fake model regression holds a plan open, attempts a concurrent plan and aborts the first; the second is refused and the first observes its own abort.
- Verification: worker uncached build, typecheck and suite passed (256 tests passed, 78 skipped); targeted lint passed. See PROGRESS. No pre-fix test or real queue was run, so the observed race is source-supported rather than reproduced in production.
- Limitations: the guard is process-local, not a distributed worker lease. It cannot stop an already-running external effect or enforce FA-100's durable payload binding. An uncooperative handler or decline logger can hold the guard indefinitely, intentionally preventing overlapping local work. Other direct users of `buildAgentPath` do not get this adapter guard. No real model, Redis, sandbox, or multi-worker test was executed. Commit: see commit containing this entry.

## FA-122 - HIGH: pre-start infrastructure failures could terminalize a named run

- Status: locally mitigated; base `f296d5a`. In `packages/runtime/src/executor.ts`, a thrown cancellation lookup or `runs.start` was caught by the generic failure handler, which attempted to finish the named run as unresolved even though no start had been confirmed. This is a source-confirmed failure path; no production incident or forged Redis delivery was demonstrated.
- Fix: only attempt the generic unresolved verdict after `runs.start` returns successfully. Fake-store regressions verify that both failed cancellation reads and rejected starts propagate without calling `finish`; existing post-start infrastructure-failure tests continue to require an unresolved verdict.
- Verification: uncached runtime build, typecheck and test passed (307 passed, 3 skipped), and targeted lint passed. See PROGRESS. No real database, Redis or model was used.
- Limitations: if a start commits in the database but its response is lost, the executor cannot know it succeeded and leaves recovery to reconciliation. A successful start does not establish exclusive ownership or bind the payload; FA-100 remains open. Pre-start cancellation and other independently authorized status changes are unchanged. Commit: see commit containing this entry.

## FA-123 - MEDIUM: embedding cache conflated providers with the same model name

- Status: fixed for provider identity within the gateway; base `7135fa9`. `packages/model-gateway/src/gateway.ts` used only the embedding model name and input text for its cache lookup. If two provider adapters use the same model name, a fallback provider's vector can be returned as a primary provider's vector after recovery. This follows directly from the former key construction; no real provider was invoked and no pre-fix test was run.
- Fix: qualify the model cache namespace with a structured provider/model pair for both reads and writes. A fake-provider regression covers primary failure, fallback, primary recovery and a subsequent primary cache hit. Existing cache prepopulation must use `embeddingProviderModelKey`; existing unqualified entries become misses.
- Verification: uncached model-gateway build, typecheck and suite passed (198 tests); targeted lint passed. See PROGRESS. The regression uses fake providers and no external API.
- Limitations: provider ID and model name do not distinguish different endpoints, accounts, model revisions or tenants when a cache is shared across gateways. Existing unqualified persistent cache entries are not migrated. Semantic-cache isolation and FA-054's shared budget remain separate issues. Commit: see commit containing this entry.

## FA-124 - HIGH: semantic cache compared embeddings from different providers

- Status: fixed for the built-in semantic cache; base `e637c32`. The gateway's semantic lookup passed only a vector, while the semantic namespace identified the completion route but not the embedding provider or model. Following an embedding-provider fallback, equal-dimension coordinates from incompatible spaces could cause an unrelated response to be reused. This is source-confirmed; no real provider or pre-fix regression was run.
- Fix: carry the embedding provider/model identity from the gateway's embedding lookup into semantic cache lookup and insertion. The in-memory cache matches that identity before comparing vectors. Fake-provider regression exercises fallback, recovery, and a subsequent same-space hit; a direct cache regression checks space separation.
- Verification: uncached model-gateway build, typecheck and suite passed (200 tests); targeted lint passed. No live provider or paid call was made. See PROGRESS.
- Limitations: external `SemanticCache` implementations must honor the new optional `embeddingSpace` argument; TypeScript cannot force an existing implementation to use it. Provider/model identity does not distinguish different endpoints, accounts or model revisions. Semantic similarity is approximate even within one space. Shared budget enforcement FA-054 remains open. Commit: see commit containing this entry.

## FA-125 - HIGH: benchmark configuration C could not converge after empty acceptance was made a skip

- Status: corrected for the benchmark's fake-provider path; base `ae79391`. The full offline test command failed 11 benchmark tests. In `benchmark/src/live-executor.ts`, C passed `NoAcceptance`, which returned zero cases, while the runtime correctly treats zero cases as skipped and blocks successful verification. As a result C exhausted revisions before review, even when its visible checks passed. No live benchmark or model was run.
- Fix: C's internal acceptance adapter now actually reruns its configured visible commands in the run workspace, with a fresh authorization callback for each and the stage abort signal. Results explicitly call them visible rechecks; zero configured commands still produce no cases and cannot pass. The separate hidden acceptance suite is still run by the scorer after execution and remains marked skipped before scoring. This is a repeated visible check, not independent acceptance evidence.
- Verification: the four previously failing benchmark suites passed together with fake models and fake runners (100 tests); benchmark typecheck and targeted lint passed. Tests include empty and failed rechecks, authorization, abort-signal forwarding, and existing hidden-suite separation. See PROGRESS. No real sandbox or live evaluation was run.
- Limitations: C now runs its visible checks twice, adding latency and resource cost not incurred in the same way by the other configurations. Existing historical measurements are not directly comparable; controlled evaluation must disclose this difference. An external scorer is still necessary to decide held-out acceptance. The later full offline test rerun passed with 225 skips; service-backed and live evaluation remain unverified. Commit: see commit containing this entry.

## FA-126 - MEDIUM: semantic cache ignored requested reasoning effort

- Status: fixed in the built-in semantic cache; base `726e6b3`. Source inspection showed that exact-cache identity included `reasoningEffort` but semantic-cache namespace did not. Requests with identical other settings and similar embeddings could therefore reuse a response produced under a different requested reasoning budget. No real model or pre-fix test was run.
- Fix: store and compare reasoning effort, distinguishing an explicit value from an omitted one. A direct in-memory regression covers low, high and omitted settings.
- Verification: uncached model-gateway build/typecheck/test passed (201 tests); targeted lint passed. See PROGRESS. No real provider was invoked.
- Limitations: external semantic-cache implementations must implement their own request namespace correctly, and semantic similarity remains approximate. This is not a hard token or billing budget. FA-054, FA-097 and FA-100 remain open. Commit: see commit containing this entry.

## FA-127 - MEDIUM: invalid semantic similarity thresholds could permit unrelated hits

- Status: fixed for the built-in semantic cache; base `b22a254`. Source inspection showed `InMemorySemanticCache` accepted `NaN`, infinity, negative or out-of-range thresholds without validation. In particular, `score < NaN` is false, so a best candidate could be returned despite not meeting any meaningful threshold. No real provider or pre-fix reproduction was run.
- Fix: reject thresholds that are non-finite, non-positive or greater than one; one remains allowed. Regression tests cover these invalid values and the boundary. This intentionally refuses configurations that previously requested zero or negative similarity thresholds.
- Verification: uncached model-gateway build, typecheck and suite passed (207 tests); targeted lint passed. See PROGRESS. No paid call or real service was used.
- Limitations: an allowed positive threshold may still be too low for a particular workload, and custom semantic caches remain responsible for their own validation. This does not resolve queue identity, shared budgets or acceptance integrity. Commit: see commit containing this entry.

## FA-128 - HIGH: sandbox client error could settle before container cleanup

- Status: mitigated for the observed event ordering; base `a473853`. In `packages/sandbox/src/runner.ts`, a client `error` event rejected the run immediately, even if an abort or timeout had already started `docker rm -f`. A caller could receive an error before removal finished and a subsequent cleanup failure could be hidden. This is source-confirmed; no real Docker failure or pre-fix regression was run.
- Fix: when cleanup is already in progress, defer the client error until cleanup settles; report a cleanup failure if removal fails. A fake-process regression aborts a run, emits a client error, verifies the promise remains pending and then simulates failed removal.
- Verification: uncached sandbox build, typecheck and tests passed (47 passed, 5 Docker cases skipped); targeted lint passed. No real container or Docker daemon was used. See PROGRESS.
- Limitations: this does not prove the container stopped when the daemon cannot remove it. The Docker creation/removal race, external processes and uncooperative cleanup remain unresolved (FA-009 and FA-118). A client error occurring before cleanup is started still rejects directly. Commit: see commit containing this entry.

## FA-129 - HIGH: sandbox cleanup failure could remain hidden if Docker client never closes

- Status: partially mitigated; base `2e3d937`. The timeout/abort cleanup promise could reject while the runner waited indefinitely for the original Docker client to emit `close` or `error`, hiding a failed removal or cleanup deadline. This is source-confirmed; no pre-fix or real-Docker reproduction was run.
- Fix: propagate cleanup rejection independently of client events, and report the cleanup deadline even if killing the removal client throws. Fake-process regressions cover a failed removal with no client close and a throwing cleanup-client kill.
- Verification: before the final error-normalization edit, uncached sandbox build/typecheck/test passed (49 passed / 5 Docker skipped); afterward, both cleanup regression files passed (8 tests), sandbox typecheck and targeted lint passed. No real container or daemon was used. See PROGRESS.
- Limitations: a rejection states that cleanup is unconfirmed, not that the container stopped. FA-130 subsequently bounded waiting for a client that never closes, but neither it nor the executor's abort grace can forcibly terminate external work. Docker startup/removal races and external effects remain unproven. Commit: see commit containing this entry.

## FA-130 - HIGH: sandbox client can keep a stopped run waiting indefinitely

- Status: partially mitigated; base `f55eba9`. Source inspection showed that successful `docker rm -f` did not settle the runner until the original Docker client emitted `close` or `error`. A client that never emits either could leave the runner pending even after cleanup completed. A synchronous exception from `child.kill` also prevented the separate container-removal attempt. No pre-fix or real-Docker reproduction was run.
- Fix: after timeout or abort, bound the wait for the Docker client to 15 seconds and reject with container state explicitly unknown if it does not exit. Attempt container removal even if killing the client throws, and surface that error after removal. Existing removal timeout and failure handling remain in place.
- Verification: uncached sandbox build, typecheck and suite passed (51 passed, 5 Docker cases skipped), including fake-process regressions for successful removal with a stuck client and a throwing client kill. Targeted lint passed. No actual Docker client, daemon or container was used. See PROGRESS.
- Limitations: the timeout requires a responsive event loop; the client or external workload may still be running after the error. An absent-container response can race with container creation, and real cleanup/termination is unverified. This does not fix FA-100, FA-054 or FA-097. Commit: see commit containing this entry.

## FA-131 - HIGH: terminal run state and event are written separately

- Status: PARTIALLY MITIGATED in the experimental strict path; legacy remains open. At base `354ab79`, `packages/runtime/src/executor.ts` called `runs.finish` before appending `run.finished`/`run.canceled`. An event-log failure between them can leave a terminal run without its terminal event while the queue reports an error. No pre-fix or real production failure was run.
- Preparation: `PostgresRunStore.finishBound` verifies a retained request and queue, updates a running row and appends its terminal event in one transaction. An isolated PostgreSQL fixture forced the terminal-event insert to fail and verified rollback to `running`, then retried and observed one terminal event; altered request, wrong queue and repeat finish were refused. The request is retained, not cleared.
- Verification: isolated PostgreSQL fixture passed 2 tests; adjacent run-store and chain tests passed 19; memory and worker typechecks, memory build and targeted lint passed. See PROGRESS. The fixture uses temporary/minimal schema and does not establish full migration or worker behavior.
- Integration update: the experimental strict worker now uses `finishBound` for normal terminal verdicts, scope refusal and final-attempt infrastructure failure; it never falls back to an unbound finish if that operation fails. A PostgreSQL-backed processor fixture forced terminal event insertion to fail after the fake handler completed: the run remained `running` and no terminal event was written. The scope-specific diagnostic remains a separate append after the atomic terminal event.
- Limitations at the strict-mode update: legacy was still the default and retained the original separate writes. The strict path did not enforce worker ownership or fence stale identical deliveries. Payload retention/cleanup, lost database responses, mixed-version rollout, real Redis and real worker bootstrap remained unresolved. FA-131 and FA-100 remain OPEN. Commit: see commit containing this entry.
- Default-worker update at `7c8281d`: worker bootstrap now supplies an unbound atomic terminal callback in legacy mode for normal verdicts, pre-start cancellation, scope refusal and final-attempt infrastructure errors. In a PostgreSQL-backed processor fixture an injected terminal-event failure rolled the run state back to `running`; normal completion and pre-start cancellation each recorded one terminal event. Scope diagnostics are still separate. This is atomicity, not delivery authentication: legacy queued payloads remain unbound (FA-100). Runtime users without the callback and mixed-version workers retain the old behavior. Real Redis/worker bootstrap, lost commit responses and worker fencing remain unverified; FA-131 stays OPEN pending those checks.

## FA-132 - HIGH: cancellation can race a successful terminal verdict

- Source-confirmed at `192158b`: the executor's last cancellation read occurs before `finishBound`, whose update previously did not check `cancel_requested_at`. A cancellation committed in between could be followed by a `succeeded` verdict. No pre-fix production incident or separate-session race was demonstrated.
- Fix: strict-mode `finishBound` refuses a `succeeded` transition when a cancellation is already recorded in the locked row. The processor's existing final-attempt error path then attempts an atomic `unresolved` verdict rather than claiming cancellation stopped the work. An isolated PostgreSQL fixture injects cancellation immediately before finish and checks the processor result and event. A direct store regression checks refusal and unresolved completion.
- Verification: isolated PostgreSQL fixture passed 2 tests, worker build and typecheck and targeted lint passed; see PROGRESS. The fixture directly writes cancellation and uses fake handler/policy/queue; it does not establish separate-session ordering, Redis retries or actual external-effect termination.
- Limitations at the initial fix: legacy mode remained vulnerable to this race. A non-final failure may remain running or be retried; strict start currently refuses a canceled running row. Cancellation that arrives after a successful finish receives an already-terminal response. Stale workers, request retention and rollout remain open; this is not a worker ownership fence. Status PARTIALLY MITIGATED. Commit: see commit containing this entry.

- Follow-up at `691dec0`: an isolated two-connection PostgreSQL fixture held a cancellation update open while strict finish waited on the row; after commit, finish was refused and no terminal event was written. A separate fake-processor fixture injected cancellation immediately before a non-final finish: the first attempt failed, the next refused the canceled running delivery, and the row remained `running`. This is a confirmed recovery gap in the fixture, not an actual BullMQ test. Automatically closing it without worker ownership could race an older live worker; safe recovery remains OPEN.
- Operator recovery follow-up: the isolated fixture passed that stuck row to `resolveStalled` with an explicit stopped-work attestation. The transaction recorded `unresolved` and a recovery event, counted one unfinished claim and left it intact. The API delegates to this operation, but the exact HTTP/worker recovery flow was not exercised. Attestation is an operator assertion, not a technical fence; do not make it without independent evidence. The demo runbook documents this manual option. Automatic recovery remains OPEN.
- Default-mode follow-up: the PostgreSQL `finish` operation now also refuses success when cancellation was already recorded. An isolated two-session fixture verified the update waits for a concurrent cancellation and refuses after it commits; a fake-handler final-attempt processor reached `unresolved`. Legacy state and terminal event writes remain separate (FA-131), and a retry or other concurrent live worker may still require investigation. No real Redis, worker bootstrap or production effect was tested. FA-132 remains PARTIALLY MITIGATED.

## FA-133 - HIGH: cancellation during a model reservation can still invoke the provider

- Source-confirmed at `9385466`: completion and streaming checked the abort signal before an asynchronous guard and durable hold, then invoked the provider without rechecking. An abort during either await could therefore initiate a model call after cancellation. No pre-fix live call or pre-fix regression was run.
- Fix: both paths check again after the guard and immediately after opening the hold. If canceled after opening, the existing pre-provider cleanup returns local token/cost reservations and attempts to release the durable hold. Fake-provider regressions cover both paths and both timing windows; no provider is invoked. If durable release fails its hold remains open for later reconciliation.
- Verification: 46 targeted fake-provider tests, gateway typecheck and targeted lint passed; initial lint failed on test generator style and was corrected. See PROGRESS. Cancellation that arrives after provider invocation may still result in a charge or in-flight work; this is not a cross-worker budget or provider-side billing limit. FA-054 remains OPEN. Commit: see commit containing this entry.

## FA-134 - HIGH: a duplicate delivery can mark running work canceled before it stops

- Source-confirmed at `8120d34`: the legacy executor reads cancellation before start, then `finishWithEvent` previously allowed its pre-start verdict to update a running row. A duplicate delivery could thus record that no stage was attempted even when another worker had started. No pre-fix production incident or real BullMQ delivery was run.
- Fix: the pre-start atomic terminal operation now requires a `canceled` verdict and a still-pending row with recorded cancellation. A running row is refused, with no terminal event. A fake-handler PostgreSQL processor fixture and a two-connection row-lock fixture verify the refusal; normal pending cancellation still succeeds.
- Verification: isolated PostgreSQL fixture PASS 2 tests, runtime PASS 87 tests, uncached worker build PASS 15 tasks, worker typecheck and targeted lint PASS. See PROGRESS. The check does not stop existing work, authenticate legacy queue payloads, fence identical active workers, or recover a run whose active worker disappears. Actual Redis, worker bootstrap and mixed versions remain untested. Status PARTIALLY MITIGATED. Commit: see containing commit.

## FA-135 - HIGH: default start can race an accepted cancellation

- Source-confirmed at `5f5dad2`: the legacy executor reads cancellation before `PostgresRunStore.start`, whose update previously did not recheck the cancellation flag. A cancellation committed between those operations could allow start and its subsequent work despite the recorded intent. No pre-fix production incident or real BullMQ delivery was run.
- Fix: the PostgreSQL start update refuses pending or running rows whose cancellation is already recorded. In an isolated two-connection test, start waited behind a cancellation update, then refused after it committed, preserving `pending` and a null `started_at`. This does not prevent cancellation after start, stop an in-flight effect, bind queue identity or fence other workers.
- Verification: isolated PostgreSQL fixture PASS 2 tests after correcting its initially missing `dispatch_options` column; initial fixture run FAIL. Adjacent run-store tests PASS 15, uncached worker build PASS 15 tasks, worker typecheck and targeted lint PASS. No real queue, API or model was used. If refusal occurs on the last delivery, a pending run can require operator recovery; retry and real service behavior remain unverified. Status PARTIALLY MITIGATED. Commit: see containing commit.
- Follow-up at `ba6e21c`: after a default start error, the worker executor attempts its atomic pre-start cancellation boundary, which only accepts a pending row with cancellation recorded. A fake-handler PostgreSQL processor fixture injected cancellation between the initial read and start on the final delivery and observed one canceled event, no started timestamp and no handler calls. A runtime test confirms that a refusal of this boundary preserves the original start error. This does not cover lost database responses, duplicate workers with already-running effects, real Redis retries or older workers; FA-135 remains PARTIALLY MITIGATED.

## FA-136 - MEDIUM: malformed drain counts can be treated as an empty queue

- Source-confirmed at `4ddb400`: the worker's drain check only rejected counts greater than zero, so a custom or faulty probe returning `NaN`, a negative or a fractional value could be treated as drained. No real Redis response with these values was demonstrated.
- Fix: reject values that are not non-negative safe integers before considering epoch adoption. Fake-probe tests cover invalid worker and active-job values and assert no epoch is adopted. Worker drain suite PASS 15 tests; worker typecheck and targeted lint PASS.
- Limitations: the check still occurs after migrations, is not atomic with worker connection or epoch adoption, and cannot rule out old workers reconnecting. No real Redis or mixed-version rollout was tested. FA-097 remains OPEN. Commit: see containing commit.

## FA-137 - MEDIUM: migration cleanup failure can return an unsafe session to the pool

- Source-confirmed at `548dd5e`: the migrator swallowed failures while unlocking its session advisory lock and resetting timeouts, then returned the client normally. If cleanup failed while the connection remained usable, a subsequent borrower could inherit the lock or session settings. No real database cleanup failure was reproduced.
- Fix: attempt all cleanup operations and release the pooled client with an error if any fails, causing node-postgres to discard it while preserving the original migration result or error. Fake-pool regressions cover each cleanup failure, successful cleanup and preservation of an earlier preflight error. Memory targeted tests PASS 5; typecheck and lint PASS.
- Limitations: no real PostgreSQL connection fault or full fresh migration chain was exercised. Discarding the session relies on node-postgres pool behavior and does not fix migration rollout ordering or stale operator attestations (FA-097). Commit: see containing commit.
- PostgreSQL follow-up at `8e8463e`: an isolated fixture used a real pool and injected an unlock failure at its client wrapper. The migrator discarded that session; a new backend acquired the same advisory lock. This was an injected client failure, not an actual network partition, and it did not run the full migration chain.

## FA-138 - HIGH: orchestrator gateway reports an unpriced model as free

- Source-confirmed at `0cfab98`: `apps/orchestrator/src/gateway.ts` constructed a price entry with zero input/output rates whenever no explicit price was provided. A successful call could therefore report numeric zero even for a priced provider. No real provider bill or pre-fix live call was examined.
- Fix: use an empty pricing table when rates are absent, so the gateway returns unknown cost; preserve explicitly supplied rates and zero cost for an actual cache hit. Fake-transport regression checks an unpriced response and a configured-price response. Orchestrator gateway/worker tests PASS 14; orchestrator typecheck, lint and uncached downstream API/dependency build PASS. No real model or charge was used.
- Limitations: configured rates are estimates, the orchestrator bootstrap currently supplies no explicit rates, historical zero-cost records cannot be corrected automatically, and this is not a shared spending limit (FA-054). Other custom gateway builders and actual provider billing remain unverified. Commit: see containing commit.

## FA-139 - MEDIUM: a mixed queue envelope silently chooses maintenance over a run

- Source-confirmed at `7ce72a7`: `buildProcessor` selected a registered named maintenance job before checking whether the payload also contained a run request. Such an ambiguous item could execute maintenance while silently ignoring its run payload. No real Redis delivery or production effect was demonstrated.
- Fix: reject a named maintenance item carrying a run request before invoking either maintenance or the run hooks. A fake-processor regression asserts that neither path runs; existing named maintenance and ordinary run tests remain. Worker processor/maintenance tests PASS 13; typecheck and targeted lint PASS.
- Limitations: this does not authenticate named jobs, prevent a queue writer from submitting a maintenance-only item, or bind legacy run payloads to durable intent (FA-100). Real Redis delivery was NOT RUN. Commit: see containing commit.

## FA-140 - MEDIUM: a retained delivery object can change during worker execution

- Source-confirmed at `0dddbc0`: `buildProcessor` passed the caller's mutable request object through an asynchronous hook and into the executor. A caller retaining that object could alter fields while the strict PostgreSQL identity operation was in progress or after it returned. No real Redis exploit or pre-fix PostgreSQL run was demonstrated.
- Fix: snapshot the JSON queue request before the hook and executor. Fake-processor tests verify a hook changing the original actor and stage cannot alter the executed request. An isolated PostgreSQL fixture simulates changing the original immediately after strict identity verification: the original fake handler runs, the altered handler does not, and the bound run finishes. Initial test/typecheck failed because the fake event sink does not retain actor; the corrected test records policy inputs. Worker processor/maintenance tests PASS 14, strict fixture PASS 2, typecheck and lint PASS.
- Limitations: this detaches the incoming object only; trusted in-process code that receives and mutates the executor's own snapshot is not fenced. It does not authenticate maintenance jobs, solve legacy queue-payload binding (FA-100), fence stale workers, or establish real Redis behavior. Non-JSON values passed directly to the processor may now be normalized or rejected, matching the queue's JSON transport. Commit: see containing commit.
