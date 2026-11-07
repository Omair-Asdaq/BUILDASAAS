# Agentic Mesh — one orchestrator + role-specialized agents + adversarial verification

Status: implemented and wired (mesh, orchestrator and adversarial layer live in
`@buildasaas/agent-runtime`; `AGENT_MESH=1` constructs it in `apps/worker/src/mesh-path.ts` and passes
the orchestrator to `RunExecutor`).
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
- **Signed cards** are required for any peer crossing the trust boundary (forgery defense).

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
| Continuous verifier + tournament + debate + red-team | `@buildasaas/agent-runtime` | `src/verifier.ts`, `src/adversarial.ts` |
| Default roster | `@buildasaas/agent-runtime` | `src/cards.ts` |
| Production construction and route/family rewrite | `@buildasaas/worker` | `src/mesh-path.ts` |
| Role worker over a model gateway | `@buildasaas/agent-runtime` | `src/role-worker.ts` |
| Reviewer calibration (kappa) | `@buildasaas/evaluation` | `src/calibration.ts` |
| Tool/skill contracts | `@buildasaas/shared-types` | `AgentContract`, `TrustLabel` |
| Human gates for cross-agent high-impact actions | `@buildasaas/approvals` | `src/gate.ts` |

## 8. Rollout

1. Docs (this file, `AGENTS.md`, README). *(done)*
2. Mesh + orchestrator + adversarial + roster + tests. *(done)*
3. Wire the orchestrator into `RunExecutor` so phases dispatch to specialist agents. *(done:
   `AGENT_MESH=1`, `apps/worker/src/mesh-path.ts`; a capability-bearing stage is dispatched and
   independently reviewed, and a critic without a parsable score is refused)*
4. Route reviewers through `model-gateway` by model family; calibrate via `evaluation`. *(next)*
5. Wire cross-agent approvals through `approvals`. *(next)*
6. Optional: A2A adapter for cross-vendor peers; signed-card verification.

## 9. Non-goals (for now)

- No real LLM calls: the verifier is a **deterministic, injectable** scorer, so the mesh,
  orchestrator and adversarial logic are testable offline. A `ModelGateway`-backed verifier
  arrives with step 4.
- No cross-organisation A2A/mTLS/OAuth: single trust zone. `AgentCard` is A2A-shaped so an
  adapter can be added without reworking the mesh.

## Sources

- Microsoft — [Multi-agent patterns](https://learn.microsoft.com/en-us/agents/architecture/multi-agent-patterns).
- Neuroscale — [Google's A2A protocol, 2026](https://neuroscaleengineering.com/articles/google-agent2agent-a2a-protocol-multi-agent-interoperability); [a2aproject/A2A](https://github.com/a2aproject/A2A).
- Kwok et al. — [LLM-as-a-Verifier](https://arxiv.org/html/2607.05391v2).
- Zylos — [LLM-as-Judge in production: agent verification 2026](https://zylos.ai/en/research/2026-04-10-llm-as-judge-production-agent-verification-2026/).
- Dual7 — [Why specialists beat one model](https://www.dual7.ai/blog/multi-agent-ai-coding/).
- explainx — [Multi-agent orchestration patterns, production guide 2026](https://explainx.ai/blog/multi-agent-orchestration-patterns-guide-2026).
- 1337skills — [LLM red teaming 2026](https://1337skills.com/blog/2026-08-20-llm-red-teaming-2026-garak-pyrit-deepteam-promptfoo/).
- Guo et al. — [MetaGPT](https://arxiv.org/abs/2308.00352); Wu et al. — [AutoGen](https://arxiv.org/abs/2308.08155).
