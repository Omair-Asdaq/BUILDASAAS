# Agentic Mesh — one orchestrator + role-specialized agents + adversarial verification

Status: implemented (mesh, orchestrator and adversarial layer live in `@buildasaas/agent-runtime`).
Audience: engineers extending the builder.

## 0. Topology invariant

**Exactly one orchestrator overlooks the whole mesh.** The orchestrator is the single
supervisor: it decomposes every goal, owns every handoff, commissions every review, reconciles
every conflict, and controls every gate. Specialists are not peers — they receive work from the
orchestrator and return artifacts to it, and they cannot dispatch to each other. There is one
orchestrator per run (and per product); scale comes from *parallel specialists under one
supervisor*, not from multiple orchestrators.

## 1. Why a mesh of specialists

A single generalist producing a whole system has four hard limits: the context window, a single
thread of execution, generalization-vs-specialization, and **no second opinion**. Research
concurs: role-specialized agents with standard operating procedures (MetaGPT, AutoGen) produce
more coherent software than single-agent generation, and ensembles beat one larger model. The
gain is not raw capability — it is that **hand-offs create inspectable seams** where errors are
caught and a human can sign off.

## 2. Topology

```
                    ┌──────────────────────────────────────────────┐
                    │            THE ORCHESTRATOR (1)              │
                    │  plans · routes · supervises · reconciles ·  │
                    │  commissions reviews · gates · enforces      │
                    │  trust/budget rules · owns task lifecycle    │
                    └───────┬────────────┬────────────┬────────────┘
        ┌───────────────────┘            │            └───────────────────┐
        ▼                                ▼                                ▼
  Product / UX                     Backend agent                    Frontend agent   … Database,
  Research · Analyst ·             (APIs, services,                 (pages, states,    DevOps, QA,
  Architect                        authz)                           a11y)              Security
        ▲                                ▲                                ▲
        └──────────────┬─────────────────┴────────────────────────────────┘
                       │  all results return to the orchestrator
              ┌────────▼─────────┐
              │ ADVERSARIAL LAYER│  continuous verifier · red-team · debate judges
              │ (independent,    │  — commissioned BY the orchestrator, never by the producer
              │  different model │
              │  family)         │
              └──────────────────┘
```

Two existing planes stay: a **control plane** (BullMQ engine + `RunExecutor`) drives work, and a
**knowledge plane** (Postgres) records artifacts, decisions and trace links. The mesh layer sits
between them.

## 3. Role roster

Exactly one agent has the `orchestrator` role. Backend and frontend are **separate agents** with
separate cards, tools, skills and prompts.

| Agent | Role | Capabilities | Tools | Family |
|---|---|---|---|---|
| **Orchestrator (×1)** | `orchestrator` | orchestrate, delegate, gate | workflow, task_store, approvals | orchestrator |
| Product / UX | `product` | write-spec | memory, spec_store | A |
| Research | `research` | research, read (**untrusted**) | web_fetch | A |
| Analyst | `analyst` | score, rank | embeddings, graph | A |
| Architect | `architect` | design-system | diagrams, cost_models | A |
| **Backend** | `backend` | implement-api, sandbox_exec | sandbox_exec, git, database | A |
| **Frontend** | `frontend` | build-ui, browser | codegen, browser | B |
| Database | `database` | migrations, database | database, migration_tool | B |
| DevOps | `devops` | deploy, git_push, change-external-state | git, sandbox_exec, iac, deploy | B |
| QA | `qa` | test | sandbox_exec, browser | B |
| Security | `security` | audit, scan | scanners, policy, read | B |
| **Critic** | `critic` | review | read | C |
| **Red-team** | `red-team` | red-team | read, probe | D |

Backend and frontend have **disjoint tool sets** (asserted in `cards.test.ts`), so the frontend
agent cannot touch migrations and the backend agent cannot ship UI states — separation of
responsibility across the typed Phase-4 API contract.

## 4. Handoff protocol

- **Agent card** (`AgentCard`): identity, role, capabilities, typed `skills` (input/output
  schemas), tools, model tier, `trustInput` label, `reviewsRoles`, `modelFamily`, `signed`.
  The shape is A2A-compatible so a cross-vendor adapter can be added later.
- **Discovery**: the orchestrator routes by `capability` + `skillId`; agent ids are never
  hard-coded into callers.
- **Mediation**: `AgentMesh.dispatch` may be called **only** by the orchestrator; any other
  `from` is rejected in code.
- **Task lifecycle** (A2A-style): `submitted → working → {completed | failed | rejected |
  input-required}`; terminal tasks never restart — a refinement is a **new task id under the same
  `contextId`**, which forces both sides to agree what "done" means.
- **Trust propagation**: every artifact carries a `trustLabel`. Untrusted input may never be
  dispatched to an agent advertising a privileged capability (`deploy`, `git_push`,
  `change-external-state`, `use_secret`) — the **Rule of Two is enforced at the seam**, not by
  prompt.
- **Trust is resolved, never declared**: a `trusted` claim is honoured only against a provenance the
  deployment recorded as trusted (`AgentMeshOptions.resolveProvenance`), and every other case
  resolves to `untrusted` — no claim, no provenance, no resolver, or a record saying untrusted. An
  unlabelled dispatch is therefore untrusted, which is why a privileged handoff now has to be
  substantiated rather than merely unrefuted. The override flag that once let a caller relabel an
  untrusted lineage is gone from `DispatchInput` entirely, so the bypass cannot be expressed. The
  same rule governs stage authorization: `RunExecutorDeps.resolveProvenance` substantiates a stage's
  claim before `PolicyEngine` sees it. Coverage and gaps: `docs/SECURITY-MATRIX.md`.
- **Minimum context**: each agent receives only what its skill needs (context pruning = cost). When
  the orchestrator has a memory governor it retrieves for the stage's role profile and attaches the
  result to an object payload under `memory` (`docs/MEMORY.md` §8). It is advisory data, never
  instructions, and the key is absent when retrieval is empty or fails.
- **Authority is declared on the card, not in the request.** Every skill declares the policy
  `authorization` (action + resource) it performs; a dispatch is authorized on **that**, and a request
  whose label differs is refused before the agent runs (§4.1).
- **A cancelled run stops a dispatch in flight.** The dispatcher's `AbortSignal` reaches the mesh, the
  dispatch settles on the abort instead of on the agent's promise, no review round follows, and the
  stage ends `unresolved` with its claim untouched (§4.2).
- **Signed cards** are required for any peer crossing the trust boundary (forgery defense).

### 4.1 Authority: the card declares, the request is checked

A stage carrying a `capability` is dispatched to the agent that advertises it. What that work *is* —
the policy action and resource — is a property of the agent's **skill** (`AgentSkill.authorization`),
because the card is the declaration this system can hold and a request's label is a claim:

- `RunExecutor` reads the declaration from the mesh (`MeshOrchestrator.requiredAuthorization`) and
  denies a mesh stage whose binding is **missing**, **empty** or **different** from the stage's
  action/resource. That happens before policy, approval, the effect claim and the dispatch, so a
  refused mesh stage leaves **no stalled claim** for an operator to resolve.
- `AgentMesh.dispatch` then authorizes the **card's** operation (`AgentMeshOptions.authorize`, a
  required dependency alongside `resolveProvenance`) with the resolved trust of the input, immediately
  before the agent runs — and it does the same for the review dispatch. A missing, malformed or forged
  binding is refused on this boundary too, so a direct `dispatch` caller cannot skip the executor's
  check. `require_approval` is a refusal here: a dispatch has no inbox to hold it in.
- The shipped roster declares one binding per skill — `read`/`model:planner` and `read`/`workflow:gate`
  (orchestrator), `web_fetch`/`research:sources` (research), `write`/`workspace` (backend and frontend),
  `migration`/`database:schema`, `release`/`environment:release`, `sandbox_exec`/`sandbox:tests`,
  `read`/`artifact:review`, and so on.
- **Custom mesh compatibility is explicit, not silent.** `AgentSkill.authorization` is optional in the
  type so an existing card compiles, and `MeshOrchestrator.requiredAuthorization` is optional on the
  runtime port so an existing custom mesh compiles — but neither absence is a bypass: a skill with no
  declaration is refused at dispatch, and a port that cannot report one denies every mesh stage. The
  fix for a custom mesh is to implement one lookup and declare one binding per skill.

What this does not claim: general policy isolation. It binds the operation a **mesh dispatch**
performs. A tool the registry holds is a definition (`{ name, descriptionHash }`), and nothing in this
repository executes a tool for a mesh stage; a deployment whose worker body calls a tool must authorize
that call itself, exactly as it must pass the signal on.

### 4.2 Cancellation: the dispatch settles on the abort

`StageSpec.signal`/the runtime port's `signal` carries the attempt's `AbortSignal` from `RunExecutor`
into `Orchestrator.runStage`, which forwards it to both dispatches, and `AgentMesh.dispatch` makes three
guarantees:

1. **A dispatch that starts after the abort records nothing and calls nothing** — there is no in-flight
   work to describe, so no task is created.
2. **A dispatch already in flight settles on the abort event**, not on the agent's promise: the task is
   recorded `canceled`, no artifact is fabricated from whatever the agent eventually returns, and the
   abandoned promise is drained so it cannot surface as an unhandled rejection. The bound is therefore
   the poll interval that observes the intent (250 ms in the executor) plus one event-loop turn — never
   the length of the model call.
3. **No further round starts.** The orchestrator checks the signal after the producer and before the
   review; a review dispatch that is aborted is rethrown rather than falling back to the orchestrator's
   own verifier, because that fallback is another model call.

The stage ends **`unresolved`** (the executor's own rule for an abort: a cut-short call is not evidence
about an effect), its claim is neither completed nor released, and the run stays for a human to close.
The worker is handed the same signal in `AgentDispatchOptions` so its own model or tool call can stop;
a worker that ignores it stops being *waited for*, not stopped — the same bound a custom local handler
gets. Evidence: `docs/final-audit/evidence/mesh-abort-2026-11-01/`.


## 5. The adversarial layer (the quality engine)

Independence is enforced by the orchestrator: a reviewer is **never** the producer, runs on a
**different model family**, and is commissioned by the orchestrator — producers cannot review
themselves. Family is **declared configuration, never inferred** from the provider, the base URL or the
model name, and `register` refuses a card that declares none. `reviewCandidateFor(producerId)` prefers
an independent reviewer; when none exists it returns the best allowed reviewer marked
`independent: false`, and the orchestrator **refuses** that review (`accepted: false`, never a pass)
and records `same-family, not independent` on the outcome and in memory. See
`docs/adr/0013-second-provider-and-family-checked-review.md`. Four mechanisms, cheapest first:

1. **Continuous verifier (LLM-as-Verifier).** Rather than a discrete score, take the
   *expectation over the scoring distribution*. A discrete 1–5 judge tied on the same candidate
   pair 88/100 times; the continuous verifier tied 0/100. Quality scales along three independent
   knobs — **granularity G**, **repeats K**, **criteria decomposition C** — implemented in
   `verifyCandidate`.
2. **Best-of-N via Probabilistic Pivot Tournament.** Generate N candidates, then a ring pass
   (cancels position bias) plus k pivots selects the best in **O(Nk)** instead of O(N²).
   Implemented in `pivotTournament`.
3. **Bounded peer debate.** Proposer ↔ critic for 1–2 rounds (one round captures most of the
   gain). The orchestrator arbitrates; a debater never judges itself; the transcript is
   persisted. Implemented in `debate`.
4. **Red-team probes.** Heuristic probes for prompt injection, destructive commands, embedded
   credentials and markdown-image exfiltration, implemented in `redTeam`.
5. **Architectural controls (the only ones that hold).** Prompt text is not a security boundary:
   - A **privileged handoff** (`PRIVILEGED_CAPABILITIES`) is refused when `redTeam` raises a
     high-severity finding against its payload — detection is a control there, not a report.
   - The **policy engine** refuses a `live-system` action unless its input's trust is *substantiated*
     (`PolicyContext.trustLabel`) — an absent label is a refusal, not a default — and it refuses
     *before* the breakers so a `humanOnly` breaker cannot downgrade that refusal into an approval.
     See `PolicyEngine.classify`.
   - Each artifact carries a **`Provenance`** record with the taint of its lineage, and that record is
     what the trust label is *resolved from*: the label can be argued from rather than taken on trust,
     and a caller cannot declare it.

`AGENT_TO_AGENT_GUARD` is retained as **defense-in-depth only** — a one-paragraph warning against
peer persuasion ("mind viruses") injected into prompts. It is no longer counted as the control it
was once described as; the enforcement lives in the mesh and the policy engine above.

Guard-rails: critics are **calibrated** against human decisions with Cohen's kappa (see
`@buildasaas/evaluation`), debates are **bounded**, and every adversarial artifact is recorded —
dissent is never hidden. The verifier score doubles as a **progress signal**: a stalled stage is
halted (`Orchestrator.progressHalted`).

## 6. Cross-cutting concerns

- **Failure**: retry + backoff per activity, graceful degradation, and **circuit breakers** at
  the mesh level (distinct from the policy engine's spend breakers).
- **Cost**: per-agent model tier (S for routing/classification, L for architecture/security),
  context pruning, and a hard per-run token budget (`Orchestrator` throws when exceeded).
- **Observability**: every task is a span (`from / to / skill / trustLabel / state`) under the
  orchestrator's run trace; `contextId` correlates related tasks.
- **Warning heeded**: *"the most expensive multi-agent system is one that does not need to be
  multi-agent"* — the mesh is only used where an inspectable seam pays for itself.

## 7. What lives where

| Concern | Package | File |
|---|---|---|
| Orchestrator (single supervisor) | `@buildasaas/agent-runtime` | `src/orchestrator.ts` |
| Mesh (cards, discovery, handoff, lifecycle, trust) | `@buildasaas/agent-runtime` | `src/mesh.ts` |
| Mesh authority binding (card-declared action/resource, authorized before dispatch) | `@buildasaas/agent-runtime`, `@buildasaas/runtime` | `src/mesh.ts`, `src/cards.ts`, `src/executor.ts` |
| Mesh dispatch cancellation (signal in, dispatch settles on the abort) | `@buildasaas/agent-runtime`, `@buildasaas/runtime` | `src/mesh.ts`, `src/orchestrator.ts`, `src/executor.ts` |
| Continuous verifier + tournament + debate + red-team | `@buildasaas/agent-runtime` | `src/verifier.ts`, `src/adversarial.ts` |
| Default roster | `@buildasaas/agent-runtime` | `src/cards.ts` |
| Reviewer calibration (kappa) | `@buildasaas/evaluation` | `src/calibration.ts` |
| Tool/skill contracts | `@buildasaas/shared-types` | `AgentContract`, `TrustLabel` |
| Human gates for cross-agent high-impact actions | `@buildasaas/approvals` | `src/gate.ts` |

## 8. Rollout

1. Docs (this file, `AGENTS.md`, README). *(done)*
2. Mesh + orchestrator + adversarial + roster + tests. *(done)*
3. Wire the orchestrator into `RunExecutor` so phases dispatch to specialist agents. *(done —
   `apps/orchestrator`'s `buildAgentExecutor`)*
4. Mesh stages honor the run's abort and require a card-declared policy binding. *(done — §4.1, §4.2)*
5. Route reviewers through `model-gateway` by model family; calibrate via `evaluation`. *(next)*
6. Wire cross-agent approvals through `approvals`. *(next)*
7. Optional: A2A adapter for cross-vendor peers; signed-card verification.

## 9. Non-goals (for now)

- No real LLM calls: the verifier is a **deterministic, injectable** scorer, so the mesh,
  orchestrator and adversarial logic are testable offline. A `ModelGateway`-backed verifier
  arrives with step 5.
- No cross-organisation A2A/mTLS/OAuth: single trust zone. `AgentCard` is A2A-shaped so an
  adapter can be added without reworking the mesh.
- No tool execution inside the mesh: `ToolRegistry` holds definitions only. A worker body that calls a
  tool, a model or a sandbox authorizes and aborts that call itself, using the signal the dispatch
  hands it (§4.2).

## Sources

- Microsoft — [Multi-agent patterns](https://learn.microsoft.com/en-us/agents/architecture/multi-agent-patterns).
- Neuroscale — [Google's A2A protocol, 2026](https://neuroscaleengineering.com/articles/google-agent2agent-a2a-protocol-multi-agent-interoperability); [a2aproject/A2A](https://github.com/a2aproject/A2A).
- Kwok et al. — [LLM-as-a-Verifier](https://arxiv.org/html/2607.05391v2).
- Zylos — [LLM-as-Judge in production: agent verification 2026](https://zylos.ai/en/research/2026-04-10-llm-as-judge-production-agent-verification-2026/).
- Dual7 — [Why specialists beat one model](https://www.dual7.ai/blog/multi-agent-ai-coding/).
- explainx — [Multi-agent orchestration patterns, production guide 2026](https://explainx.ai/blog/multi-agent-orchestration-patterns-guide-2026).
- 1337skills — [LLM red teaming 2026](https://1337skills.com/blog/2026-08-20-llm-red-teaming-2026-garak-pyrit-deepteam-promptfoo/).
- Guo et al. — [MetaGPT](https://arxiv.org/abs/2308.00352); Wu et al. — [AutoGen](https://arxiv.org/abs/2308.08155).
