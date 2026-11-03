# Policy & Governance — Autonomous SaaS Builder

The system is **deny by default**. No side-effecting action executes unless the policy
engine returns `allow`. Actions classified as sensitive or irreversible require human
approval. Everything is audited.

## 1. The policy decision

Every side-effecting action is intercepted and evaluated:

```
authorize(actor, action, resource, context) -> PolicyDecision
```

`PolicyDecision.result` is one of:

| Result | Meaning |
|---|---|
| `allow` | execute immediately |
| `deny` | blocked; reason recorded |
| `require_approval` | block on a human gate (the approval gate in `packages/approvals`) before executing |

The decision, its reason, and its context are persisted as a `policy_decision` and an
`audit_event`.

### Decision order (as implemented)

`PolicyEngine.decide()` evaluates in this order and the **first match wins**, so the order decides how
strong the outcome can be:

1. **Kill switch** (global / product / agent) → `deny`
2. **Untrusted lineage on a live-system action** → `deny`. Deliberately *before* the breakers: a
   `humanOnly` breaker would otherwise downgrade this refusal into an approval, and approval is the
   wrong answer for input that cannot be trusted. `live-system` comes from
   `PolicyEngine.classify(action)`, derived from the same sets the `deploy`/`irreversible` guards use,
   so a rule keyed on it cannot drift from them.
3. **Circuit breakers** — `open` → deny; `pauseSpend` / `pauseDeploy` → deny
4. **Allowlist** → deny-by-default when the action is not listed
5. **Budget** → deny (or `require_approval` if configured) when spend or tokens exceed the remainder
6. **Gates that ask for a human** → `require_approval`, in this order: the `humanOnly` breaker (any
   action that is not read-only); an **irreversible** action without explicit confirmation; a
   **sensitive** action; and an action whose blast radius is at or above the **approval threshold**
   (`POLICY_APPROVAL_THRESHOLD=write|live-system`, R23), allowlisted or not. A recorded approval
   (`PolicyContext.approved`) answers any of them and turns the result into `allow`; it is read only
   here, after every refusal, so it can never unlock a `deny`.
7. Otherwise → `allow`

The run executor asks those questions instead of stopping at them. With an inbox wired (the worker's
`DurableApprovalHandoff`), a stage held at step 6 raises `<action> on <resource> (stage <key>)` for
its run in Approvals with the policy's reason as evidence, waits, and on approval authorizes the stage
again with `approved` on its context — so a kill switch engaged while it waited still refuses it. A
denial makes the stage `denied` (the run fails); no decision in time leaves it `blocked` (the run is
`unresolved`).

**What that one approval covers.** A handler declares the internal actions its body performs
(`StageHandler.internalActions`: `model_call`, `write`, `sandbox_exec`, `egress`, `web_fetch`), and the
executor appends them to the **same** question — `internal action 'model_call' performed by stage 'code'`
— in a fixed order, under the same gate key, so a redelivery resumes the same row. On `approved`, and only
after the stage re-authorizes to `allow`, those actions become the attempt's
`StageContext.approvedActions`, and an internal `require_approval` for one of them is satisfied
(`coveredByStageApproval`, `packages/runtime/src/internal-approval.ts`) with a reason naming the stage
approval. Everything else is unchanged: a `deny` is decided before the approval is read, an action the
handler did not declare stays a gate that fails the stage, and the set is per attempt — not per resource, not
a lease, not a grant that outlives the stage.

**The declaration is also what the boundary asks about.** A stage the policy *allows* is not yet a decision
about its body's effects: a `read` stage (`plan`, `review`, research `normalize`) is allowed outright under a
`write` threshold while the `model_call` it declares is held. So when a stage is allowed and its handler
declares actions, the executor authorizes each of them once at the boundary — same actor and context, the
stage's own resource — and a `deny` denies the stage before the effect claim and the body, while a
`require_approval` becomes that same single question. Nothing else happens there: no claim, no body, no
`approvedActions`, and no second question when the stage is already held. Two bounds follow, both recorded in
FA-013: coverage is by **action name**, not per resource (an approved `write` covers every path that stage
writes), and a resource-specific custom policy is outside the probe — it asks about the stage's resource, so
an engine keyed on a host or a workspace path can still hold a call inside the body, where the real resource
is checked and the stage fails. A declaration is therefore a claim about the whole body: an action the
handler *can* perform is probed even when this attempt's params mean it would not, so an over-broad
declaration can deny a stage that would have run.

Provenance is an *input* to the decision (`PolicyContext.trustLabel` / `provenanceId`) and is never
looked up inside it: `authorize()` stays pure and testable without a database. The proof of one
direction and the other lives in `packages/policy/src/trust.test.ts`.

The lookup itself happens at the boundaries, and both now require it. `RunExecutorDeps.resolveProvenance`
and `AgentMeshOptions.resolveProvenance` are **required** fields, so there is no configuration in which
the claim goes unexamined: the running worker resolves against `PostgresProvenanceStore.taintOf` (the
`provenance` table), and a deployment with no provenance store supplies `NO_PROVENANCE`, which knows
nothing and therefore grants nothing. The executor *downgrades* a claim it cannot substantiate — the
policy then denies the live-system action and records why — while the mesh *refuses* a privileged
handoff whose trust was only claimed, because a rejected dispatch is the safe answer where a
downgraded label could still be acted on. Neither boundary reads the claim from the payload as
authority.

## 2. Enforcement points

Policy is enforced at the boundaries, not left to agents:

1. **ModelGateway** — pre-call budget check; credential lease check; block on budget.
2. **Tool registry** — every tool call authorized before dispatch.
3. **Sandbox runner** — resource/egress limits; no host mounts.
4. **Git/deploy adapters** — push, release, and rollback require approval.
5. **Secrets broker** — issues short-lived, scoped leases only.
6. **DB/migration adapter** — dry-run + reversibility check before apply.
7. **Kill switch** — checked first on every action.

**Stage label ≠ authority.** The action and resource a run request carries are the caller's words, so
a registered handler declares the operation it performs (`StageHandler.requiredAuthorization`) and the
param that names the run's project (`requiredProjectParam`). The declaration is either a fixed
`{ action, resource }` or a **resolver** over the stage context: a deployment's target arrives in its
params, so no fixed resource could be honest about it. The executor resolves it once per attempt, from
the same params the body will act on, and refuses a stage that disagrees *before* policy, approval, the
effect claim and the handler body; a resolver that answers `undefined` — or throws — has not established
the operation, and that is a refusal, not a pass. A stage labelled `read` therefore cannot reach a
handler that fetches the web, calls a model, writes a workspace, runs a sandbox command or deploys.

Bound in the running worker: `plan`/`code`/`test`/`review` (agent path), `scope`/`collect`/`normalize`/
`score`/`specify` (research), `package` (release), the deployment stages, a generic `sandboxHandler`, and
every handler loaded from `WORKER_HANDLERS`:

- **the deployment handler** declares a resolver that derives `request_deploy`/`request_rollback` on
  `deployment:<projectId>:<environment>` from the stage's own target params, so a stage labelled `read`,
  or one naming another project's or another environment's target, is refused before the handler.
  `DeploymentService` remains the authority for the `deploy`/`rollback` it performs — it asks policy for
  the concrete operation from trusted state, checks the configured environment authority and a
  fingerprint-bearing approval, and re-checks all of it immediately before the provider call;
- **`sandboxHandler` requires `authorization.resource`** in the type and refuses at construction when it
  is absent or empty, so an unbound sandbox registration is not buildable;
- **a `WORKER_HANDLERS` module handler must declare** `requiredAuthorization` (a binding or a resolver)
  **or** `readOnly: true`, and the loader refuses the module at boot — naming the handler and the reason —
  otherwise. This is a deliberate **fail-closed compatibility break**: a module written before this rule
  and left unannotated no longer loads. One line per handler fixes it, and "this handler performs no
  effect" is itself a declaration worth making someone type.

A handler that performs an effect also checks policy *at that effect* — model completion, workspace
write, sandbox command, egress host, knowledge write — because the stage that surrounds it is not the
same operation. A refusal raised by one of those internal checks ends the stage; an **advisory** one (the
agent path's rejected-revision knowledge write) skips the effect and never changes the stage's verdict.
An internal check that returns `require_approval` is satisfied only by the stage approval that named that
action (§1 above), and fails the stage otherwise: the supported human gate is the stage boundary, which asks
once — naming the operation **and** the declared internal actions, whether the stage's own label was held or
allowed — instead of interrupting a running stage per file or per provider attempt. The built-in paths
declare what they can perform (`evidence/internal-approvals-2026-11-01/00-inventory.md`); a custom handler
that declares nothing keeps the older behaviour, so an internal hold inside it still fails its stage.

**Mesh dispatch is bound to the card.** A stage carrying a `capability` selects no local handler, so its
authority is the one the resolved agent's **skill declares** (`AgentSkill.authorization`). The executor
reads that declaration from the mesh (`MeshOrchestrator.requiredAuthorization`) and denies a stage whose
binding is missing or names a different action/resource — before policy, approval, the effect claim and
the dispatch — so a label cannot describe privileged agent work as a cheaper operation. The mesh then
authorizes the **card's** operation itself (`AgentMeshOptions.authorize`, a required dependency, which
re-asks policy immediately before the agent runs, review dispatches included) and refuses a missing,
empty or forged binding on its own boundary too. A mesh decision that holds for a human is a refusal:
there is no approval inbox inside a dispatch. The shipped roster declares one binding per skill
(`read`/`model:planner`, `write`/`workspace`, `web_fetch`/`research:sources`, `release`/
`environment:release`, …). Not covered, and named in FA-013: a **custom mesh port** that omits
`requiredAuthorization` cannot authorize a mesh stage at all, so every mesh stage through it is denied
rather than dispatched on its label, and a capability whose card declares no binding is refused — which
is why the default roster is explicit.

## 3. Human-controlled boundaries

These always require a human decision (irreversible, sensitive, or costly):

- Spending beyond a run/product/portfolio budget cap.
- Using or rotating credentials; accessing sensitive data.
- Pushing to shared branches; creating/merging PRs; publishing releases.
- Production deployments, migrations, and destructive operations (delete, drop, wipe).
- Legal/compliance obligations (terms, privacy, licensing, data retention).
- Disabling or overruling a safety control.
- Committing to or discontinuing a product in the portfolio.
- Adopting a scope drafted from research (`research.scope`): the brief cites its evidence, and only an
  operator's approval makes it a build's specification and starts that build.

**Learning from these decisions is analysis, never automation.** `approvalPatterns`
(`packages/approvals/src/patterns.ts`, served as `GET /api/governance/patterns` and shown as *Gate history*
on the console's Approvals page) reads the decided approvals and reports, per gate, how often each outcome
was chosen and how long a decision took, and calls a gate with at least 10 one-sided decisions
`always-approved` or `always-denied`. That is a question for an operator — does this gate still earn its
interruption; why does the agent keep asking for what is always refused — and nothing more: no gate is
relaxed, no permission granted and no approval decided from it. The requests that were approved are exactly
the ones a human looked at, so their history cannot show that the next request is safe.

## 4. Budgets

- Run/product/portfolio budget entries and alerts are design goals, not established for every cost.
- **At the gateway**, a configured cap is per **route** (`provider|model`); an estimated reservation
  that would cross it refuses the call. The estimate and configured prices are not a guaranteed
  provider bill. Reported usage is priced; an invoked attempt with unknown usage keeps its reservation
  in memory and is warned about. The default in-memory ledger records it separately, but custom ledgers
  can omit the hook. Holds reset on process restart, and live benchmark totals do not yet incorporate
  this uncertainty. Reasoning tokens count as output tokens.
  A malformed response is a failed step, never a retried one
  (`docs/adr/0014-real-provider-gateway.md`).

## 5. Secrets

- A central broker holds provider keys and service credentials.
- Agents request a **lease**: scoped, short-lived, auditable.
- Secrets are never written to logs, prompts, artifacts, or the event log.
- Rotation and revocation are broker operations, themselves audited.

## 6. Irreversible-operation guards

- A curated allowlist defines irreversible actions.
- Each requires: explicit approval, a prior production snapshot, and a documented
  rollback/restore path.
- If validation fails after the operation, the system auto-restores the known-good
  state and opens an incident.

## 7. Sandbox & egress isolation

- Untrusted/generated code, third-party dependencies, adversarial tests, and risky
  experiments run only in sandboxes.
- CPU/memory/time ceilings; network egress deny-by-default with allowlists.
- Pre/post snapshots enable restore. The control host is never a target of generated
  code.
- Egress control applies to the **agent runtime** as well as sandboxes: every agent
  network call (`web_fetch`, browser automation, notifications, outbound HTTP) is
  routed through an allowlisting proxy with TLS SNI inspection, and DNS resolution
  for unlisted names is blocked. Denylists are insufficient (exfiltration has
  traversed trusted domains); the control is an allowlist.
- **What is implemented (sandboxes).** A sandbox granted egress runs on `buildasaas-egress`, an
  *internal* Docker network with no route out; its only way out is the `egress-proxy` service
  (`packages/sandbox/src/egress-proxy.ts`), which tunnels HTTPS (`CONNECT`) to allowlisted hosts on
  port 443 and refuses everything else without opening an upstream connection. Every decision is
  logged (`docker compose logs egress-proxy`). Measured locally: external DNS does not resolve on
  that network, so a name cannot be used as a side channel. The runner refuses a request for a host
  the proxy does not grant (`DockerRunnerConfig.egressHosts`). The agent runtime's own calls are not
  yet routed through it.
- **Dependencies are installed, never written.** The coder declares packages in `package.json`; a
  fixed install command (`AGENT_PATH_INSTALL`, e.g. `npm install --ignore-scripts`) fetches them over
  the registry-only egress, each host authorised as the deny-by-default `egress` action; the checks
  then run offline. A candidate that writes under `node_modules/` or `.git/` is written not at all and
  counts as a failed attempt (`PROTECTED_PATH_SEGMENTS`).
- **What may be installed is an allowlist (`AGENT_PATH_INSTALL_ALLOWLIST`).** Before anything is
  authorised or fetched, `refusedDependencies` compares the candidate's `package.json` with the
  baseline's: every added or changed version must be a registry range (a git, `file:`, `link:`, tarball
  or `user/repo` source is refused — it would reach past the registry-only egress), and with an allowlist
  a package the project did not already declare must be on it. A refusal installs nothing and goes back
  to the coder as the failed `install` check, naming the packages; the coder's prompt lists what may be
  added. A malformed name in the list is refused at boot. Residual risk, **only when the allowlist is
  unset**: a package the model chose (including a typosquat) runs its code during the offline checks — it
  cannot reach the network, but it could falsify a result; the reviewer sees the `package.json` diff.

## 8. Audit & compliance

- `audit_event` is append-only and hash-chained; tampering is detectable.
- Every decision links actor → action → resource → outcome → artifacts.
- Compliance posture (data handling, retention, licensing, privacy) is reviewed by the
  Security agent and recorded; findings are tracked to resolution.
- Data-flow inventory maps where PII lives, how it is redacted, and who may access it.

## 9. Kill switches & circuit breakers

- Scope: `global`, `product`, or `agent`.
- When enabled, all matching actions are denied and in-flight work is paused or rolled
  back. Enabling/disabling a switch is itself an audited, approval-gated action.
- **Graded breakers** complement the binary kill switch so the system can
  self-throttle without a full stop: `pause-spend` (stop new model/tool spend),
  `pause-deploy` (hold releases, allow read-only work), and `human-only`
  (all side-effecting actions require approval). Breakers trip on budget, error-rate,
  or anomaly thresholds and are themselves audited. See §10 and the cost governor.

## 10. Trust & provenance (prompt-injection defense)

The policy engine authorizes *actions*; it does not establish *intent*. Indirect prompt
injection does not forge a permission — it forges a motive using legitimate ones. Because
agents process untrusted external content (web pages, documents, tool output, retrieved
memory) on the same token stream as instructions, injection is a first-class
architectural threat, not a prompting problem. Rationale and evidence: see
`docs/ARCHITECTURE-IMPROVEMENTS.md` §2. OWASP mappings: ASI01 (goal hijack), ASI06
(memory poisoning), ASI07 (inter-agent), ASI09 (human-agent trust).

- **Rule of Two** — no single operational context combines untrusted input, sensitive
  systems, and external state change; where all three are required, the state-changing
  half is human-gated.
- **Quarantined context** — a privileged agent that plans and calls tools never receives
  raw untrusted content directly; a quarantined agent ingests it and returns typed,
  labelled data only.
- **Provenance labels** — every artifact and every derived value carries a trust label
  (`trusted`/`untrusted` plus source) that propagates across agent handoffs; tool calls
  are gated on those labels.
- **Structural isolation** — untrusted content is delimited/marked as data before it
  reaches any model (baseline hygiene, not a boundary).
- **Memory writes** — content derived from untrusted input is written to memory as
  untrusted, with provenance, and never promoted to procedural (operating) memory
  without validation.
- **Tool integrity** — tool metadata/descriptions are hashed and pinned; a change
  requires human re-approval (defeats rug-pull and tool poisoning); descriptions are
  treated as data, never instructions.
- **Lies-in-the-Loop-safe gates** — high-risk approvals render the exact low-level
  operation (command string, HTTP request, migration DDL, diff), never an LLM-generated
  natural-language summary.
- **Deterministic hygiene** — strip Unicode Tag characters (U+E0000–U+E007F) from
  untrusted content; reject or sanitize Markdown image syntax and reference-style links.
- **Classifiers are a layer, not a boundary** — guardrail classifiers reduce volume;
  they never make a high-stakes action safe on their own.

## 11. Failure of governance

- A policy engine outage fails closed (deny), never open.
- Approval timeouts escalate to a human; they never auto-approve.
- Missing or malformed policy input is treated as `deny`.
