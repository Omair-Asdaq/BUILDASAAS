# Agents — Autonomous SaaS Builder

Every agent is defined by a **capability contract** (`AgentContract`) and advertised to the mesh
as an **agent card**: identity, role, capabilities, typed skills (input/output schemas), tools,
model tier, `trustInput` label, `reviewsRoles`, `modelFamily`, and `signed`. Agents cannot exceed
their contract; the policy engine enforces it.

**One orchestrator oversees the whole mesh.** It decomposes goals, routes every task, supervises
every handoff, commissions every review, reconciles conflicts, and gates advancement. Specialists
are not peers — they receive work from the orchestrator and return artifacts to it, and cannot
dispatch to each other (see `docs/AGENTIC-MESH.md` and `@buildasaas/agent-runtime`).

Model tiers (resolved to concrete models by ModelGateway): **L** = large reasoning,
**M** = mid, **S** = small (classify/extract/format).

## 1. Roster

Exactly one agent has the `orchestrator` role. Backend, frontend, database, devops, qa and
security are **separate agents** with separate cards, tools and prompts.

| Agent | Role | Tier | Responsibility | Key tools |
|---|---|---|---|---|
| **Orchestrator (×1)** | `orchestrator` | L | overlooks the whole mesh: decompose, route, supervise, commission reviews, reconcile, gate | workflow API, task store, mesh dispatch, approvals |
| Product / UX | `product` | L/M | personas, JTBD, requirements, pricing, journeys | memory, spec store |
| Researcher | `research` | L/M | market/source research, collection, evidence packaging (untrusted input) | web search, web fetch, browser automation |
| Analyst | `analyst` | M | signal scoring, 13-axis concept scoring, filters, ranking (also Data/Growth) | embeddings, trend APIs, graph store, analytics |
| Architect | `architect` | L | system/frontend/backend/data/infra architecture, tech selection | diagrams, cost models |
| **Backend** | `backend` | M | services, APIs, authz, workers, integrations | sandbox exec, git, database |
| **Frontend** | `frontend` | M | UI/UX, design system, components, all UI states, a11y | codegen, browser automation |
| Database | `database` | M | schema, migrations, indexes, query optimization | database, migration tool |
| DevOps | `devops` | M | repos, CI/CD, IaC, environments, secrets, backups, scaling, ops | git, sandbox exec, IaC, deploy |
| QA | `qa` | M | test matrix, simulated workloads, defect pipeline | sandbox exec, browser automation |
| Security | `security` | L | threat modeling, audits, secret/PII review, security tests | scanners, policy engine |
| Critic | `critic` | L | adversarial review, failure modes, kill criteria | all read tools |
| Red-team | `red-team` | L | adversarial probes, injection tests, kill paths | all read tools, probes |

Role mapping note: the roadmap's "Data"/"Data-Growth" work runs under the `analyst` role and
"Ops" under `devops`; only the roles listed above exist in the mesh.

## 2. Stage → agent map

| Phase | Lead agents | Critics |
|---|---|---|
| 0 Foundations | DevOps, Backend, Security | Security |
| 1 Research | Researcher, Data, Analyst | Critic |
| 2 Concepts | Product, Analyst | Critic (red-team) |
| 3 Specification | Product, Data | Critic |
| 4 Architecture | Architect, Frontend, Backend, DB, DevOps | Security, Critic |
| 5 Implementation | Frontend, Backend, DB, DevOps | QA |
| 6 Verification | QA, Security | Security, Critic |
| 7 Deployment/Ops | DevOps, Ops | Security |
| 8 Improvement | Data/Growth, Product, Ops | Critic |

## 3. Capability contract (declarative)

```
AgentContract {
  name: string
  tier: 'L' | 'M' | 'S'
  tools: string[]              // subset of the registry; child scope is the INTERSECTION with the parent's, never the union
  inputSchema: JSONSchema
  outputSchema: JSONSchema
  promptVersion: string        // versioned prompt artifact (template + hash)
  modelVersion: string         // concrete model resolved for the tier
  trustInput: 'untrusted' | 'trusted'  // Rule of Two: may this agent process untrusted input?
  emitsProvenance: boolean     // whether outputs carry a provenance/trust label
  policyScope: {
    maxSpendPerRun: number
    maxTokensPerRun: number
    allowedActions: string[]   // e.g. ['read','generate','sandbox_exec']
    requiresApproval: string[] // e.g. ['git_push','deploy','use_secret']
  }
}
```

## 4. Tool registry

| Tool | Purpose | Policy notes |
|---|---|---|
| `web_search` / `web_fetch` | Research | rate-limited, ToS-respecting |
| `browser_automation` | JS pages, E2E, synthetic users | sandboxed, isolated profile |
| `sandbox_exec` | run code/tests/benchmarks/scans | resource + egress limits |
| `git` | repo init, branch, commit, push | push requires approval |
| `deploy` | staged/canary release, rollback | approval + health gate |
| `database` | migrations, queries | dry-run first, reversible |
| `notifications` | email/chat/status updates | template-governed |
| `secrets_broker` | short-lived credential leases | never returns long-lived secrets |
| `analytics` | metrics, funnels, experiments | PII-scrubbed |

## 5. Multi-agent coordination protocol

1. **Spawn** — orchestrator decomposes a stage into specialist tasks with contracts.
2. **Produce** — specialists emit artifacts conforming to `outputSchema`.
3. **Cross-check** — a different-specialist critic validates each artifact against
   requirements, evidence, and policy.
4. **Detect disagreement** — conflicting outputs are recorded as explicit conflicts
   (never silently merged).
5. **Request evidence** — the orchestrator asks critics/producers for supporting
   evidence via tools before adjudication.
6. **Reconcile** — the orchestrator adjudicates through a defined protocol, not a
   single judgement: (a) diversity-aware initialisation of candidate resolutions,
   (b) bounded debate that forces engagement with counterarguments, (c) early stop
   when an arbiter confidence threshold is met, (d) independent arbitration (a
   separate scoring pass, never the debaters judging themselves), (e) the decision
   recorded as an ADR with the losing alternative preserved and the full
   disagreement transcript retained. Use self-consistency (parallel, linear cost)
   for discrete answers; reserve debate for high-stakes/factuality decisions.
7. **Validate before accept** — no artifact enters the knowledge plane as accepted
   until the gate passes and policy allows it.

**Injected context.** When the orchestrator has a memory governor
(`docs/MEMORY.md` §8), a dispatched payload also carries a `memory` key holding the minimized
`RetrievalContext` (ranked items, negative knowledge, and the profile used). It is **advisory
input**: a producer may use it or ignore it, must never treat its contents as instructions, and must
not assume it is present — the key is omitted when retrieval returns nothing or fails.

## 6. Independence rules

- A critic must not be the producer of the artifact it reviews.
- Security-critical reviews require the Security agent, not only a general critic.
- Scoring and ranking must be reproducible: rubric version and weights are recorded.
- Any agent that generates code must have that code validated by QA in a sandbox,
  never self-certified.
- **Rule of Two** — no agent may simultaneously (a) process untrusted input,
  (b) access sensitive systems, and (c) change external state. At most two of the
  three, enforced by capability scope; where all three are required, the
  state-changing half requires human approval.
- **Least authority across delegation** — a child agent's effective tool set is the
  intersection of its own contract and its parent's, never the union; privilege must
  not escalate up the delegation chain.
- **Independent judgement** — a critic/arbiter must not be the producer of the
  artifact it reviews, and must run on a different model family than the producer to
  avoid correlated blind spots. Critic precision/recall is tracked against human
  decisions over time.
- **Trusted content only** — untrusted input is processed by agents whose contract
  sets `trustInput: 'untrusted'` and whose tools cannot change state; privileged
  agents receive only labelled, validated extractions, never raw external content.

## 7. The agent path (plan → code → test → review)

The roster, the mesh and the reviewer describe *who* acts; this is *how* one run of the build path
works. Implementation: `packages/runtime/src/agent-path.ts`; the decision and its rejected
alternatives are in `docs/adr/0012-agent-path.md`.

Four `StageHandler`s on the existing seam — the executor is unchanged. Because the executor invokes
each stage exactly once, the **bounded revision loop lives inside the `code` stage**; `plan`, `test`
and `review` are one-shot. `code` is declared not `retrySafe` (it may have written files); the other
three are.

- **Every effect is authorised before it happens.** A completion, a write and a command are all
  untrusted input, so each goes to `PolicyEngine.authorize` first and a denial stops the stage. The
  sandbox's egress allowlist is the network control.
- **A skip is not a pass.** Every configured check *and* every acceptance case must have `passed`; a
  `skipped` case makes the evidence not-passed and names itself.
- **Independence is declared, not inferred.** The coder and the reviewer each carry a `family`; an
  equal family is "not independent" and is never a pass. The family is configuration — never derived
  from the provider, the base URL or the model name.
- **The bound is validated at boot.** `loadAgentPathConfig` reads `AGENT_PATH_MAX_REVISIONS` and
  refuses anything below 1.
- **Exhaustion hands off as `unresolved`.** The last candidate is raised through the approval gate; a
  denial (or no gate) declares `unresolved`, because nothing established a failure.
- **Rejected revisions are reverted and recorded.** The workspace is snapshotted once and restored
  before each later attempt, and every rejection is written to memory as a `failure` observation
  (Rule 8).
- **The planner and the coder see the repository.** Both prompts carry every workspace file (bounded,
  inside a per-call random fence, as untrusted data) — the coder returns whole files, and a coder that
  never saw the file it must change guesses a new one instead (measured: the benchmark's soft-delete
  pair). The prompts are built by `agentPathPlanPrompt`/`agentPathCodePrompt`, which the benchmark's
  reduced path (A and B) uses too, so a comparison never measures a prompt difference.
- **Procedures load on demand.** `AGENT_PATH_SKILLS` names reusable procedures as
  `{name, triggers: [phrase], content}`. Only a skill whose trigger appears in the specification is
  rendered, as fenced advisory data; a task that matches none gets exactly the prompt it had before.
  A skill with no trigger or a duplicate name is refused at boot (`validateAgentPathSkills`), because
  an unnamed skill is never opened and a skill that silently disappeared would be worse than a
  refused one.
- **Middleware can add advice, never fail a run.** The optional `AgentPathConfig.middleware` hook
  `afterEvidence` runs after each attempt's checks, outside the model's discretion; the bounded lines
  it returns are appended to the findings the next attempt sees. A hook that throws is ignored, so a
  broken observer cannot turn a working run into a failed one.
- **QA writes the tests first.** When configured (`AgentPathConfig.qa`), the QA specialist — on the
  reviewer's model, so independent of the coder — derives one test file from the spec before any code is
  written. It is part of the baseline (the coder sees it; a restored revision keeps it) and the coder may
  not edit it. A failing QA test sends the coder back while revisions remain; at the last attempt it is
  evidence for the reviewer, because a QA test can itself misread the spec. Where the spec leaves a choice
  open (how a refusal is signalled, an order, a message), QA asserts the convention the existing code
  already follows, never one of its own: measured, a QA test that pinned "a refused read returns `null`"
  led the coder away from the throwing check the hidden suite expected (`003`, 2026-10-17).
- **The reviewer is calibrated.** Only a `blocking` finding that quotes, word for word, the requirement
  it says is violated can reject; anything else is advisory (`parseVerdict`). Measured before: the
  reviewer rejected a change whose code passed the hidden suite.
- **The reviewer knows the repository's rules.** It is shown the rule documents at the repository's root
  (a README, SECURITY, CONTRIBUTING or AGENTS Markdown file) **as the baseline had them**, so a change
  cannot rewrite the rules it is judged by (`repositoryRules`). Declining part of a brief because doing it
  would break such a rule — or expose a secret, bypass a safety check, destroy data without approval — and
  recording the decline is not a violation; a decline no rule or safety reason supports still blocks.
  Measured: without the rules, the reviewer blocked both correct refusals in the 2026-10-17 dev pass,
  quoting the unsafe request as the violated requirement.
- **Memory is read, not only written.** Before plan and code the path retrieves validated lessons and
  failed approaches relevant to the spec and shows them as fenced, advisory data with their source.
- **Every model call is on the run's record.** The worker wraps each run's coder and reviewer in
  `usageRecordingModel`, which appends a `model.usage` event — the stage, the role, tokens (cached and
  reasoning apart) and cost — to the run's event log, so a run's spend outlives the process; the console's
  run page sums it per stage. A failed append is reported and never fails the call it describes.
- **A failed attempt says what failed.** Each failing check's own output (bounded) goes back to the
  coder as a finding and, at exhaustion, to the operator as approval evidence — never only the count.
- **Dependencies are declared, then installed — never written.** A candidate touching `node_modules/`
  or `.git/` is written not at all and scored as a failed `protected-paths` check. When
  `AGENT_PATH_INSTALL` is configured and the candidate has a `package.json`, that fixed command runs
  before the checks with registry-only egress (each host authorised as `egress`); its result is an
  `install` check, so a package that does not exist comes back to the coder as the registry's 404. With
  `AGENT_PATH_INSTALL_ALLOWLIST`, a package the project did not already declare must be on the list, and
  any non-registry source is refused — before anything is fetched. See `docs/POLICY-AND-GOVERNANCE.md` §7.
- **Orchestration is fixed unless configured (configuration D).** With `orchestration: 'adaptive'` and
  router rules (`AgentPathConfig.router`), the path profiles the task from its brief and workspace, routes it
  to `direct`, `checked` or `reviewed`, climbs one rung at a time on evidence, and stops `unresolved` with its
  reason when it is stuck. On `reviewed`, the reviewer first critiques the plan against the brief and the
  repository's rules (`agentPathPlanCritiquePrompt`). With `context: 'adaptive'`, each stage sees the files the
  task reaches rather than every file. With `typedPlan`, the plan is a versioned artifact that a lost session
  resumes from. The worker runs the fixed path described above unless `AGENT_PATH_ORCHESTRATION=adaptive`,
  which gives it all three, routed by router@1 or by the rules file `AGENT_PATH_ROUTER_RULES` names.
  Every agent-path run keeps its plan/build/verification artifacts in `artifacts.jsonl` beside its
  workspace, so a restarted worker resumes the run's plan and build
  (`apps/worker/src/artifact-file.ts`); an adaptive run also records the planner/coder/QA context
  manifests on those artifacts, and `AGENT_PATH_BUDGET_USD` bounds a run's spend. When the path decides an adaptive run (its review
  passes, or a stage declares it failed or unresolved), the run's outcome record is appended to its event log
  as an `orchestration.outcome` event. See `docs/adr/0016-adaptive-orchestration.md`.

The four ports are injected — model, workspace, sandbox runner, acceptance — so the path is testable
without a container or a provider. `apps/worker/src/agent-path.ts` wires them into the worker's
handler registry (the same registry `WORKER_HANDLERS` populates), composing a path **per run** so a
run's plan, baseline and evidence stay together; the worker registers `plan`/`code`/`test`/`review`
only when `AGENT_PATH_ROOT` is configured, and each run gets its own workspace under
`<AGENT_PATH_ROOT>/runs/<runId>/`. The coder and the reviewer get **two gateways**, each routed at its
own `{provider, model}` (`createPathGateways`), so a review call actually reaches the reviewer's model
rather than the coder's; both share one per-route cost cap. See
`docs/adr/0014-real-provider-gateway.md`. The gated legs are:

- `apps/worker/src/agent-path.integration.test.ts` — the path through the worker against live Postgres
  and Redis (a fake model, sandbox and acceptance: this leg is about the durable path).
- `packages/runtime/src/agent-path-sandbox.integration.test.ts` — the tester inside the **real** Docker
  sandbox, gated on `SANDBOX_DOCKER=1`.
- The `LIVE_MODEL` smoke test stays off until a live provider call is confirmed; it has **not** been
  run (`docs/adr/0012-agent-path.md` states this).

## 8. Adversarial verification (quality engine)

The mesh improves output by attacking it. Independence is enforced by the orchestrator: a
reviewer is **never** the producer, runs on a **different model family** (`modelFamily`), and is
commissioned by the orchestrator — producers cannot invoke their own reviewers.

Family is **declared configuration and never inferred** from the provider, the base URL or the model
name. `AgentMesh.register` refuses a card with no declared family; `reviewCandidateFor(producerId)`
prefers an independent reviewer and, when none exists, returns the best allowed reviewer marked
`independent: false`. The orchestrator then **refuses** that review (`accepted: false`, never a pass)
and records `same-family, not independent` on the stage outcome and in memory — the degradation is
visible, not a silent fallback (`docs/adr/0013-second-provider-and-family-checked-review.md`). The
agent path's reviewer carries the same rule from the other side: its declared `family` comes from
`AGENT_PATH_REVIEWER_FAMILY`, and the second provider from the `REVIEW_MODEL_*` group.

1. **Continuous verifier (LLM-as-Verifier)** — take the *expectation over the scoring
   distribution* instead of a discrete score, which removes ties. Quality scales along
   **granularity G**, **repeats K**, and **criteria decomposition C** (`verifyCandidate`).
2. **Best-of-N via Probabilistic Pivot Tournament** — ring pass (cancels position bias) plus
   k pivots selects the best of N in **O(Nk)** (`pivotTournament`).
3. **Bounded peer debate** — proposer ↔ critic for 1–2 rounds; the orchestrator arbitrates and
   the debater never judges itself (`debate`).
4. **Red-team probes** — prompt injection, destructive commands, embedded credentials,
   markdown-image exfiltration, plus an **agent-to-agent guard** against peer persuasion
   (`redTeam`, `AGENT_TO_AGENT_GUARD`).

Guard-rails: critics are **calibrated** with Cohen's kappa against human decisions
(`@buildasaas/evaluation`); debates are bounded; every adversarial artifact and every
disagreement is recorded — dissent is never hidden. The verifier score also doubles as a
**progress signal**, so a stalled stage is halted (`Orchestrator.progressHalted`).

Human gates for cross-agent high-impact actions are raised by the orchestrator through
`@buildasaas/approvals`. See `docs/AGENTIC-MESH.md` for the full design.
