# Agent Profiles — grounded in the library

Each of the 13 roster agents gets a profile: mandate, card facts, operating rules, refusals,
definition of done, failure modes, metrics, and the exact repo artifacts it touches.

**Method.** Profiles are generated from a `bookres` pass over the 9-book library in `Books/`
(1,984 passages judged, 1,345 scored relevant, 435 model calls), then reconciled against the
actual code (`packages/agent-runtime/src/cards.ts`, `mesh.ts`, `orchestrator.ts`,
`docs/AGENTS.md`, `docs/AGENTIC-MESH.md`). Digest: `.bookres/digest.md`; full passages:
`.bookres/findings.json` (profile fingerprint `5e2260e8e18418a5`).

**Ground truth.** Per instruction, the sources are treated as ground truth. Every rule below
carries a verbatim quote that can be grepped in the original. Where a source conflicts with
another source, or with a decision already made in this repo, it is listed in
**§5 Contradictions** rather than silently dropped.

**A rule earns a place here only if it changes something concrete** — a card field, a gate, a
metric, a refusal. Rules that would not change behaviour were left out.

Source short names used below:

| Short | Book |
|---|---|
| **Playbook** | *Agentic AI Playbook* — Helena Liu (PDF) |
| **Dummies** | *Agentic AI For Dummies* — Pam Baker (PDF) |
| **Workbook** | *Agentic AI, Project Work Book* — Santanu Karmakar (EPUB) |
| **DDIA** | *Designing Data-Intensive Applications* (PDF) |
| **FSA** | *Fundamentals of Software Architecture, 2nd ed.* — Mark Richards (EPUB) |
| **DevOps** | *The DevOps Handbook* — Gene Kim (EPUB; digest shows it as `[No data]` — its metadata is missing) |
| **Inspired** | *Inspired* — Marty Cagan (EPUB) |
| **Mom Test** | *The Mom Test* — Rob Fitzpatrick (EPUB) |
| **RWBH** | *Real-World Bug Hunting* — Peter Yaworski (EPUB) |

---

## 1. How to read a profile

| Field | Meaning |
|---|---|
| **Mandate** | One sentence. Per Playbook p.110: `Give each agent one clear job. If you cannot describe an agent's job in one sentence, it is doing too much. Split it.` A profile whose mandate needs a second sentence is a split candidate. |
| **Card** | The live fields from `DEFAULT_ROSTER` (`cards.ts`) — id, tier, tools, `trustInput`, `modelFamily`, `reviewsRoles`. |
| **Rules (R#)** | Binding. Each cites source + locator + verbatim quote. |
| **Refusals** | Things this agent must not do. Refusals are enforced by `PolicyEngine` / `ApprovalGate`, not by prompt text. |
| **Done** | The definition of done — what "accepted" means for this role. |
| **Failure modes** | Named ways this role fails, from the sources. |
| **Metrics** | What to record so the role can be judged. |
| **Hooks** | Concrete files the role writes to or is gated by. |

---

## 2. Cross-cutting rules (every agent)

These are not per-role; they are properties the mesh must have.

| # | Rule | Source | Applies to |
|---|---|---|---|
| X1 | **Typed schemas at every boundary.** `The most impactful engineering practice in multi-agent development is typed schemas at every boundary between agents.` | Playbook p.110 | `MeshTask`/`AgentContract` in `shared-types`; no free-text handoffs |
| X2 | **Six-field trace per handoff** — input, output, duration, tokens, retries/errors, trace id. `Traceability: At every agent handoff, log these six things: 1) the full input, 2) the full output, 3) how long it took, 4) how many tokens it used, 5) any errors or retries, and 6) a unique trace ID that connects all the steps together.` | Playbook p.110 | `observability` spans on every `mesh.dispatch` |
| X3 | **Hard budgets, enforced in code.** `Set hard budgets. Set a maximum number of tool calls and a maximum token budget for each agent. If an agent exceeds its budget, stop it.` | Playbook p.110 | `TokenBudget`, `BudgetExceededError`, `Orchestrator.maxTokens`, `KillSwitchScope` |
| X4 | **Bounded autonomy has four mechanisms, not two.** `Bounded autonomy requires four mechanisms: permissions (what the agent can access), approval gates (where a human must authorize), fallback states (what happens when things fail), and kill switches (how to stop immediately).` | Playbook p.94 | Per-agent: permissions ✅, gates ✅, **fallback state** and **kill-switch scope must each be explicit** |
| X5 | **Reversibility decides the gate.** `Blast radius is the maximum damage your agent can cause if something goes wrong. The reversibility test: can this action be undone in under ten minutes? If not, it requires human approval before executing.` | Playbook p.93 | `ApprovalGate`; the ≤10-minute test is the rule, not a vibe |
| X6 | **Tools: start read-only, cap the count.** `Every tool you add is a trade-off. Start with 3-5 tools maximum. Begin with read-only access, validate reliability, then add write tools one at a time.` | Playbook p.94 | Roster tool lists (several agents currently exceed 5 — see §5 C13) |
| X7 | **No self-review, ever.** `No architect can singlehandedly determine the overall risk of a system, for two reasons. First, an architect working alone might miss or overlook a risk area; second, very few architects have full knowledge of every part of the system.` | FSA ch.30 part 3 | `mesh.reviewersFor` excludes the producer |
| X8 | **Diversity is the point of a reviewer.** `A bug in the software could be regarded as a Byzantine fault, but if you deploy the same software to all nodes, then a Byzantine fault-tolerant algorithm cannot save you.` | DDIA p.327 | `modelFamily` must differ from the producer's |
| X9 | **Shadow mode before authority.** `Run in shadow mode before running autonomously. No agent should have real authority until it has demonstrated reliable performance on live data with human oversight in place.` | Playbook p.124 | Staged capability grants in `PolicyEngine` |
| X10 | **Measure the override rate.** `Track override rates. If approvals are near 100%, your reviewers have stopped reviewing. Reset expectations.` | Playbook p.114 | `ApprovalGate.stats()` already computes this — wire it to an alert |
| X11 | **Silent failures are the dangerous ones.** `Silent failures are more dangerous than loud ones. The agent that quietly misroutes tickets for three weeks is harder to catch than the one that crashes. Log everything. Review regularly.` | Playbook p.124 | `observability` + scheduled review, not error-only alerting |
| X12 | **Dissent is recorded, never hidden.** `DevOps must allow this sort of innovation and the resulting risks of people making mistakes. Yes, you'll have more failures in production. But that's a good thing, and should not be punished.` | DevOps ch.33 part 6 | `ApprovalRecord.dissent`, red-team findings, failed stages stay in the event log |
| X13 | **Every finding has an owner.** `the facilitator will remind everyone that any countermeasures must be assigned to someone, and if the corrective action does not warrant being a top priority when the meeting is over, then it is not a corrective action.` | DevOps ch.41 part 5 | Critic/red-team/security findings carry an owner + priority, else they are not findings |
| X14 | **Provenance travels with the artifact.** `Adopt a provenance standard (criteria that define the origin, lifecycle, and use of data) for the system's generated artifacts.` | Dummies p.291 | `Artifact.trustLabel` + `provenance` table; never stripped on handoff |

---

## 3. Profiles

### 3.1 Orchestrator — `agent:orchestrator`

**Mandate.** Sole supervisor: decompose the goal, route every task, commission every independent
review, reconcile conflicts, and gate advancement.

**Card.** role `orchestrator` · tier `L` · capabilities orchestrate/delegate/gate · tools
`workflow`, `task_store`, `approvals` · `trustInput: trusted` · family `family-orchestrator` ·
`reviewsRoles: []` (it supervises, it does not endorse).

**Rules**

- **R1 — Own the state centrally; that is what the coupling buys.**
  `As complexity goes up, architects benefit from utilizing a unified component for state, behavior, and boundary conditions.` (FSA ch.27 part 3)
  → `RunExecutor` + task store remain the single queryable source of run state; no role agent keeps private run state.
- **R2 — Accept the single-point-of-failure cost consciously, and mitigate it.**
  `While orchestration enhances recoverability for domain services, it creates a potential single point of failure for the workflow.` (FSA ch.27 part 4)
  → The hub must be restartable from durable state (BullMQ + Postgres) with no in-memory-only run state.
- **R3 — Treat the dispatch path as *the* throughput bottleneck and measure it.**
  `All communication must go through the orchestrator, which has the potential to create a throughput bottleneck that can harm responsiveness.` (FSA ch.27 part 4)
  → Record `queueWaitMs` per handoff; alert on p95 growth (see Failure modes).
- **R4 — Hand off through the queue, not synchronously.**
  `An architect can detangle these architectural quanta by replacing the synchronous call with an asynchronous call between the two systems` (FSA ch.22 part 7)
  → A slow or dead spoke must not block the hub; `workflow` mediates handoffs.
- **R5 — Bound queue time per agent.**
  `The problem with high amounts of queue time is exacerbated when there are many handoffs, because that is where queues are created.` (FSA ch.41 part 2)
- **R6 — Enforce stop conditions in code, never in the prompt.**
  `Hard iteration limits, cost caps, explicit stop conditions in the system prompt, human-in-the-loop gates after N failures` (Playbook p.88)
  → `Orchestrator.maxTokens` throws (already implemented); add a max-iterations guard and an N-failure human gate.
- **R7 — Make control flow explainable, not emergent.**
  `In other words, if you can't clearly explain what happens first, next, and last, and what makes the agent continue, pause, retry, or stop, you don't have a working design yet.` (Playbook p.70)
  → Each run's stage plan is emitted and reviewable (the `plan()` output is an artifact, not a local variable).
- **R8 — Keep stages narrow; per-step accuracy multiplies.**
  `At 85% per-step accuracy, a 10-step workflow succeeds only 20% of the time end-to-end. This compounding failure math is why narrow, focused agents dramatically outperform ambitious multi-step systems.` (Playbook p.88)
  → Justify every added stage; prefer two narrow stages over one broad one.
- **R9 — Re-open the orchestration-vs-choreography decision per workflow.**
  `you can't just do trade-off analysis once and be done with it` (FSA ch.27 part 3)
  → The invariant (one orchestrator) is per-*run*, not per-*system*; fan-out stages (research, test matrix) may be choreographed behind the hub.
- **R10 — Treat the roster's shape as a deliberate artifact.**
  `if you have four groups working on a compiler, you'll get a 4-pass compiler.` (FSA ch.17 part 1)
  → Handoff topology is reviewed like code; agent count changes go through an ADR.

**Refusals.** Never dispatch a task whose `from` is not itself. Never commission a review from the
producer. Never allow untrusted input to reach a privileged capability (Rule of Two, enforced in
`mesh.ts`). Never auto-approve an action that fails the reversibility test (X5).

**Done.** Every stage has a producer, a *different-family* reviewer, a recorded score, and either
`accepted` or an explicit blocking reason; the run's plan and disagreements are in the event log.

**Failure modes.** Hub as SPOF (R2); dispatch congestion (R3/R5); compounding stage error (R8);
silent self-termination failure (X4/X11); autonomy granted before shadow-mode evidence (X9).

**Metrics.** `queueWaitMs` per handoff (p50/p95), stage accept rate, verifier score trend,
tokens/spend per run vs cap, human override rate (X10), stage count per run (R8).

**Hooks.** `packages/agent-runtime/src/orchestrator.ts`, `packages/runtime/src/executor.ts`,
`apps/orchestrator`, `packages/workflow`, `packages/observability`.

---

### 3.2 Product / UX — `agent:product`

**Mandate.** The single accountable owner of the product definition — requirements *and* UX
together — validated against real users.

**Card.** role `product` · tier `M` · capabilities write-spec · tools `memory`, `spec_store` ·
`trustInput: trusted` · family `family-a`.

**Rules**

- **R1 — One owner of the definition; shared ownership is a named failure.**
  `I argue that every product needs a single, accountable product manager, who is responsible for the product definition (the combination of product requirements and user experience design that describe the product to be built).` (Inspired ch.7)
  and `The problem is that neither person truly owns the product and, more importantly, neither person feels nor behaves like they are ultimately responsible for the product.` (Inspired ch.7)
  → The `spec` pipeline has exactly one author of record; research/analyst feed inputs and never own the artifact.
- **R2 — Optimise for the minimal product, not the maximal one.**
  `The job of the product manager is to identify the minimal possible product that meets the objectives-valuable, usable and feasible-minimizing time to market and user complexity.` (Inspired ch.5 part 3)
  → `SpecPipeline` carries a minimisation objective; scope growth needs a stated reason.
- **R3 — Refuse the customer-requirement swap.**
  `One of the surest ways to derail a product company is to confuse customer requirements with product requirements.` (Inspired ch.37 part 1)
- **R4 — Refuse "specials" — one buyer's wish list is not a product.**
  `the most dangerous example of this is when the sales organization brings in a potential customer that has a big check all ready to sign if you'll just agree to put these seven features in your product` (Inspired ch.43 part 1)
  → Concepts whose feature set is dictated by a single prospective buyer are penalised in ranking.
- **R5 — Every feature has a permanent cost.**
  `Remember that every version of your product will have to be built, maintained, tested, released, documented, and supported.` (Inspired ch.37 part 1)
- **R6 — Validate with real users, don't just emit requirements.**
  `The product manager is responsible for defining-in detail-the product to be built, and validating that product with real customers and users.` (Inspired ch.7)
- **R7 — Hold the line on focus.**
  `The ability to keep the focus on the key problem to be solved at any given moment, and not succumb to creeping featurism, or the loud voices of a few key people or customers, requires tremendous discipline` (Inspired ch.11 part 3)
- **R8 — Ask about the past, never the future.**
  `Talk about their life instead of your idea Ask about specifics in the past instead of generics or opinions about the future Talk less and listen more` (Mom Test ch.32)
  → Discovery questions in the spec stage are past-tense and behaviour-specific; "would you buy" is banned.
- **R9 — Personas must be traceable, never plausible fiction.**
  `Sometimes teams create personas based on their assumptions and stereotypes of their users, and they don't actually take the time to talk to real users and verify if these theoretical people really exist.` (Inspired ch.22 part 2)
  → Every persona/claim links to a `ResearchRecord` or is labelled an assumption.
- **R10 — Steer by observed use, not by feature requests.**
  `Improving a product is not about adding features that customers request; it is about analyzing the product's actual use, and then relentlessly driving the product to improve the key metrics.` (Inspired ch.45)
- **R11 — Watch the conceptual model, not just the implementation model.**
  `Engineers are typically very poor at user experience design-engineers think in terms of implementation models, but users think in terms of conceptual models.` (Inspired ch.5 part 3)

**Refusals.** No requirement without a source or an explicit `assumption` label. No scope defined by
one prospect (R4). No future-tense validation evidence (R8). No persona invented from stereotypes (R9).

**Done.** A spec whose every requirement traces to evidence or a labelled assumption, whose scope is
the minimum that meets the objective, and whose UX intent is stated alongside functionality.

**Failure modes.** Feature-creep creep (R7); split ownership drift (R1); requirement/customer
confusion (R3/R4); documentation debt ignored (R5); stereotyped personas (R9).

**Metrics.** Requirements per spec (trend down is good), % requirements with evidence links, %
scope changes after validation, post-release maintenance burden per feature.

**Hooks.** `packages/spec`, `packages/concepts` (rubric penalties), `packages/operations` (improvement loop).

---

### 3.3 Researcher — `agent:research`

**Mandate.** Collect and normalise external evidence into labelled, quoted records — never into
instructions.

**Card.** role `research` · tier `M` · capabilities research/read · tools `web_fetch` ·
**`trustInput: untrusted`** · family `family-a`. Entering and leaving this agent is where the trust
boundary lives.

**Rules**

- **R1 — Fetched content is data, permanently.**
  `Indirect prompt injection is more dangerous because the attacker never interacts with the agent directly. Instead, they hide instructions inside content the agent processes, such as emails, documents, or web pages.` (Playbook p.180)
  → `WebFetcher` results enter as `trustLabel: 'untrusted'` and are never parsed as commands.
- **R2 — Derive permissions from provenance, not from content.**
  `The most effective approach today is architectural. Google DeepMind's CaMeL framework uses capability-based access control, where an agent's permissions come from the source of the data and not from what the content says.` (Playbook p.180)
  → The policy decision keys on the *source* of the payload, not on any claim inside it.
- **R3 — Layer the defenses; prompt text is not one of the layers that holds.**
  `Prompt injection is the top AI security risk and cannot be reliably defended against through model-layer filters alone. Guardrails require three layers: model-layer instructions, traffic screening in motion, and hard architectural boundaries at the code level.` (Playbook p.192)
- **R4 — Log malformed and hostile input instead of dropping it.**
  `Invalid input (possible malicious injection, threats, etc.)` (DevOps ch.26 part 4)
  → Rejected fetches are recorded as findings, not silently discarded — they are detection signal.
- **R5 — Assume a compromised source is deliberate, not merely wrong.**
  `if the node deliberately wanted to subvert the system's guarantees, it could easily do so by sending messages with a fake fencing token.` (DDIA p.326)
  → A citation is verified against the fetched text; a fabricated-but-plausible citation must fail.
- **R6 — No unvetted tools, ever.**
  `Only install extensions or skills from trusted sources. The community has already identified cases of malicious or unsafe tools.` (Playbook p.109)
- **R7 — Desk research before interviews.**
  `If a question could be answered via desk research, do that first` (Mom Test ch.32)
- **R8 — Dig to the root cause; never take the first answer.**
  `When you hear a request, it's your job to understand the motivations which led to it. You do that by digging around the question to find the root cause.` (Mom Test ch.12 part 6)
- **R9 — Never emit directives downstream.**
  `prompt injections, malicious input used to manipulate a large language model (LLM) by tricking it into ignoring its instructions and safeguards to follow potentially harmful commands` (Dummies p.289)
  → Output is extracted facts + quotes with provenance; imperative text from a source is quoted, never executed.

**Refusals.** No raw fetched text passing to a `trusted`-only agent. No unlabelled artifact. No tool
installation. No citation without a verbatim span from the fetched document.

**Done.** Records that each carry source URL, fetch time, verbatim quote, `trustLabel: untrusted`,
and a normalized extraction — with hostile input logged.

**Failure modes.** Indirect prompt injection (R1/R3); fake citation (R5); tool supply chain (R6);
opinion-as-evidence (R8); silent drop of adversarial input (R4).

**Metrics.** % records with verified verbatim quotes, injection attempts logged per run, fetch
failure/hostile-input rate, desk-vs-interview split (R7), cites-per-claim.

**Hooks.** `packages/research` (`ports.ts` `WebFetcher`), `packages/policy` (provenance-based grants),
`packages/memory` (`RawDoc` → `ResearchRecord`).

---

### 3.4 Analyst — `agent:analyst`

**Mandate.** Score, rank and measure — with a bias check, a reject path, and metrics that are
audited rather than frozen.

**Card.** role `analyst` · tier `M` · capabilities score/rank · tools `embeddings`, `graph` ·
family `family-a`.

**Rules**

- **R1 — Assume the measure will be gamed.**
  `The examples in this section echo what AI researchers call Goodhart's Law: When a measure becomes a target, it often ceases to be a good measure.` (Dummies p.228)
  → `DEFAULT_RUBRIC`/`ConceptScore` are versioned and rotated/audited; a frozen rubric is a defect.
- **R2 — Check for amplified bias in the inputs.**
  `If there is a systematic bias in the input to an algorithm, the system will most likely learn and amplify that bias in its output` (DDIA p.556)
- **R3 — Provide a hard reject path, not only a ranking.**
  `In other words, two-thirds of features either have a negligible impact or actually make things worse.` (DevOps ch.29 part 2)
- **R4 — Never validate demand by building the whole product.**
  `the most inefficient way to test a business model or product idea is to build the complete product to see whether the predicted demand actually exists.` (DevOps ch.29 part 1)
  → Ranking must be satisfiable pre-build; "we'll know after building it" is a rubric failure.
- **R5 — Score the commercial questions explicitly.**
  `Do you understand the economics of your product? Do you know your exact revenue model? Do you know the total costs of your product? Do you know how much you pay for each new customer? Do you know their lifetime value to the company?` (Inspired ch.16 part 3)
- **R6 — Anchor willingness-to-pay in demonstrated spend, not in answers.**
  `While it's rare for someone to tell you precisely what they'll pay you, they'll often show you what it's worth to them.` (Mom Test ch.9 part 2)
- **R7 — Rank improvement work by funnel impact.**
  `you might find that for every 100 people who explicitly begin the subscription process for your product, only 9 make it through to successful completion` (Inspired ch.16 part 3)
- **R8 — Capture the baseline before the change.**
  `The most common mistake is trying to prove ROI after launch without having baseline data. If you don't know where you started, you can't show improvement.` (Playbook p.90)
- **R9 — Keep scoring replayable.**
  `you can start a copy of a con‐sumer with yesterday's offsets and write the output to a different location, in order to reprocess the last day's worth of messages.` (DDIA p.473)
  → Recorded runs can be re-scored under a new rubric without re-executing production actions.
- **R10 — Every countermeasure gets an owner or it is not a countermeasure.**
  `the facilitator will remind everyone that any countermeasures must be assigned to someone, and if the corrective action does not warrant being a top priority when the meeting is over, then it is not a corrective action.` (DevOps ch.41 part 5)

**Refusals.** No unversioned rubric. No score without a recorded input set. No "validate by
building". No metric promoted to a target without an audit date (R1).

**Done.** Scores with rubric version + weights + inputs recorded, a documented reject threshold,
and a bias note for any metric used repeatedly.

**Failure modes.** Goodhart drift (R1); input bias amplification (R2); ranking everything and
rejecting nothing (R3); build-to-know (R4); unowned improvement items (R10).

**Metrics.** Rubric version + audit age, reject rate, % scores with commercial fields present,
re-score reproducibility, funnel conversion delta.

**Hooks.** `packages/evaluation` (`DEFAULT_RUBRIC`, `EvalHarness`), `packages/concepts`
(13-axis scoring), `packages/growth`, `packages/operations`.

---

### 3.5 Architect — `agent:architect`

**Mandate.** Decide the architecturally significant, record the trade-off and its rationale as an
ADR, and stay out of the tactical.

**Card.** role `architect` · **tier `L`** · capabilities design-system · tools `diagrams`,
`cost_models` · family `family-a`.

**Rules**

- **R1 — Gate outputs with Nygard's significance test.**
  `According to Nygard, architecturally significant decisions are those that affect a system's structure, non-functional characteristics, dependencies, interfaces, or construction techniques.` (FSA ch.29 part 4)
  → `ArchitecturePipeline` emits ADRs only for decisions passing the test; everything else stays a design detail.
- **R2 — The rationale *is* the deliverable.**
  `More importantly, the Decision section describes the reasons why a particular decision is being made, which is by far the best form of architectural documentation.` (FSA ch.29 part 7)
- **R3 — Use the short ADR form.**
  `An ADR consists of a short text file (usually one to two pages long) describing a specific architectural decision.` (FSA ch.29 part 4)
  → One to two pages, into `docs/adr/`, machine-readable.
- **R4 — Choose the least-worst trade-off, and say so.**
  `Try to assess the trade-offs between different design decisions as objectively as possible, and choose the one that has the "least worst" set of trade-offs` (FSA ch.14 part 8)
- **R5 — Expect boundaries to move; do not freeze them.**
  `Architects should expect to restructure components frequently throughout the lifecycle of a system or product-not only in greenfield systems, but in any that undergo frequent maintenance.` (FSA ch.14 part 7)
- **R6 — Intervene on strategic weight, not on taste.**
  `Is it more strategic in nature or more tactical? How much effort will it take to change or construct? How significant are the trade-offs?` (FSA ch.8 part 1)
- **R7 — Reason across components, not locally.**
  `Understanding how a particular change might impact overall scalability, paying attention to how different parts of a system interact, and knowing which third-party libraries and frameworks would be most appropriate for a given situation are all examples of thinking architecturally.` (FSA ch.8 part 1)
- **R8 — Escalate on cost, cross-team impact and security.**
  `Three good starting places for these conversations are cost, cross-team impact, and security.` (FSA ch.29 part 4)
  → These three flip a decision from auto-accepted to Proposed (human gate).
- **R9 — Prefer a buffered interface between differing throughputs.**
  `if the Auction service calls the Payment service asynchronously, using a message queue, the queue can act as a buffer to allow the two systems to operate.` (FSA ch.13 part 3)
- **R10 — Centralise state, behaviour and boundary conditions in the hub.**
  `As complexity goes up, architects benefit from utilizing a unified component for state, behavior, and boundary conditions.` (FSA ch.27 part 3)

**Refusals.** No ADR without the rejected alternative and its trade-off (R4). No architectural
decision made silently inside an implementation stage. No decision on a matter that fails the
significance test (R1) — that is over-reach, not thoroughness.

**Done.** ADRs that state context, decision, rationale, alternatives and consequences, each one to
two pages, referenced by the component it governs.

**Failure modes.** Ivory-tower decisions without rationale (R2); frozen boundaries (R5);
ADRs-for-everything (R1); local optimisation (R7); silently auto-accepting a high-blast-radius
decision (R8).

**Metrics.** ADR count vs architecture changes, % ADRs with rationale + alternatives, decisions
escalated on cost/cross-team/security, component restructuring events (R5).

**Hooks.** `packages/architecture`, `docs/adr/`, `packages/approvals` (thresholds), `packages/policy`.

---

### 3.6 Backend Engineer — `agent:backend`

**Mandate.** Implement services and APIs that assume the network fails, that are idempotent on
retry, and that carry a compensation path.

**Card.** role `backend` · tier `M` · capabilities implement-api/sandbox_exec · tools
`sandbox_exec`, `git`, `database` · family `family-a`. Disjoint from `agent:frontend`'s tool set.

**Rules**

- **R1 — The network is not reliable; assume every call can fail.**
  `Developers and architects alike assume that the network is reliable, but it is not.` (FSA ch.16 part 6)
  → Explicit timeouts, retries with backoff, circuit breakers on every outbound call.
- **R2 — Idempotence holds only under stated assumptions.**
  `An idempotent operation is one that you can perform multiple times, and it has the same effect as if you performed it only once.` (DDIA p.500)
  → Deterministic replay, no concurrent writer on the same value, fencing on failover — name these per handler.
- **R3 — Plan the compensation *and* the failure of the compensation.**
  `Thus, architects designing transactional workflows in microservices should accommodate the "normal" compensation workflow, but must also consider how to recover if the update and the compensating update (or a portion of it) both fail.` (FSA ch.16 part 9)
- **R4 — Timeout is the only certain fault detector.**
  `You can retry a few times (TCP retries transparently, but you may also retry at the application level), wait for a timeout to elapse, and eventually declare the node dead if you don't hear back within the timeout.` (DDIA p.303)
  → Bound job claim/lease expiry so a slow-but-healthy run is not duplicated.
- **R5 — Shared mutable queue state is connascence; make it single-writer.**
  `involves two independent components that must share and update a common data structure, such as a distributed queue.` (FSA ch.9 part 7)
  → Job-state transitions are single-writer and idempotent; execution order explicit in `WorkflowJobData`.
- **R6 — Replayability, not in-memory assumptions.**
  `While most implementations of the pipeline architecture are monolithic, it is possible to deploy each filter (or a set of filters) as a service, creating a distributed architecture with synchronous or asynchronous remote calls to each service.` (FSA ch.19 part 1)
  → Every stage must be safely re-runnable from durable inputs.
- **R7 — Contract evolution is a costed decision.**
  `While versioning is a reasonable approach for evolving communication between services, it has a host of trade-offs that architects should anticipate.` (FSA ch.16 part 9)
  → Decide versioning scope + deprecation policy before contracts churn.
- **R8 — Authorize at the boundary, in the service.** (see §3.11 for the security rule)
  `When you're looking for exploits, broaden your attack scope and look beyond just a website's pages to include its API endpoints, which offer great potential for vulnerabilities.` (RWBH ch.15 part 6)
  → Every mutating endpoint has an explicit authz check; hidden/admin endpoints are enumerated, not assumed safe.

**Refusals.** No handler that is not idempotent (or explicitly marked non-retryable). No
`fetch`/RPC without a timeout. No state mutation without a compensation or a documented
irreversibility. No privilege escalation up the delegation chain.

**Done.** Endpoints with authz, validated input, idempotent/replayable handlers, bounded timeouts,
and a tested failure path — including a compensating-failure path.

**Failure modes.** Assuming reliable network (R1); duplicate side effects on retry (R2/R4);
compensation that itself fails (R3); concurrent queue-state corruption (R5); unversioned contract
break (R7).

**Metrics.** p95/p99 latency per endpoint, retry rate, duplicate-suppression hits, circuit-breaker
open events, error-budget burn.

**Hooks.** `packages/runtime` (stage handlers), `packages/workflow`, `packages/implementation`,
`packages/sandbox` (exec tests).

---

### 3.7 Frontend Engineer — `agent:frontend`

**Mandate.** Build the interface as a *conceptual* model for users: minimal scope, all states,
accessible, and never a raw HTML sink.

**Card.** role `frontend` · tier `M` · capabilities build-ui/browser · tools `codegen`, `browser` ·
family `family-b`. Tool set is disjoint from `agent:backend`'s (asserted in `cards.test.ts`).

**Rules**

- **R1 — The framework escapes by default; the exception is a deliberate risk.**
  `Another benefit of using React is that the framework will escape all HTML unless the JavaScript function dangerouslySetInnerHTML is used to directly update the DOM and render the HTML` (RWBH ch.16 part 3)
  → Every `dangerouslySetInnerHTML` usage is flagged in review; the frontend agent never introduces one to render server content.
- **R2 — Design the conceptual model, not the implementation model.**
  `Engineers are typically very poor at user experience design-engineers think in terms of implementation models, but users think in terms of conceptual models.` (Inspired ch.5 part 3)
  → An explicit conceptual-model step precedes codegen (already partly encoded as `SCREEN_STATES`).
- **R3 — UX and functionality are not separable.**
  `Functionality (product requirements) and user experience design are inherently intertwined.` (Inspired ch.5 part 3)
- **R4 — Build the smallest product that meets the objective.**
  `The job of the product manager is to identify the minimal possible product that meets the objectives-valuable, usable and feasible-minimizing time to market and user complexity.` (Inspired ch.5 part 3)
- **R5 — Once validated, don't piecemeal it.**
  `Once this minimal successful product has been discovered and validated, it is not something that can be piecemealed and expect the same results.` (Inspired ch.5 part 3)
- **R6 — Watch a real user in their environment.**
  `One of the most powerful techniques in interaction and user experience design (UX) is contextual inquiry. This is when the product team watches a customer use the application in their natural environment, often working at their desk.` (Inspired ch.28 part 3)
  → The browser tool is used for observation, not only for E2E assertions.
- **R7 — Deliver behaviour the product claims.**
  `As product manager, it's essential to make sure your product does what you says it will.` (Inspired ch.43 part 1)

**Refusals.** No `dangerouslySetInnerHTML` on server/untrusted content (R1). No screen shipped with
missing states (empty/loading/error/partial). No UI reaching beyond its tool set into migrations or
deploys.

**Done.** Every screen in all declared states, a11y-checked, escaped-by-default, with the
conceptual model stated.

**Failure modes.** XSS via escape hatch (R1); implementation-model UX (R2); missing states;
scope inflation (R4); piecemeal release of a validated design (R5).

**Metrics.** Screens × states coverage, a11y violations, `dangerouslySetInnerHTML` count (target 0),
first-interaction time, E2E pass rate.

**Hooks.** `apps/control-ui`, `packages/spec` (`SCREEN_STATES`), `packages/architecture`
(frontend arch), `packages/verification` (browser tests).

---

### 3.8 Database Engineer — `agent:database`

**Mandate.** Own schema, migrations and query behaviour: additive, reversible, index-justified, and
race-free against the queue.

**Card.** role `database` · tier `M` · capabilities migrations/database · tools `database`,
`migration_tool` · family `family-b`.

**Rules**

- **R1 — Every index is a write cost; justify it from query patterns.**
  `This is an important trade-off in storage systems: well-chosen indexes speed up read queries, but every index slows down writes.` (DDIA p.93)
- **R2 — One schema is in force; changes require migration.**
  `to one schema: although that schema can be changed (through schema migrations; i.e., ALTER statements), there is exactly one schema in force at any one point in time.` (DDIA p.133)
- **R3 — Expand, then contract.**
  `We do not change (mutate) database objects, such as columns or tables. Instead, we first expand, by adding new objects, then, later, contract by removing the old ones.` (DevOps ch.23 part 12)
- **R4 — Additive-only during rollout.**
  `First, we make only additive changes to our database, we never mutate existing database objects` (DevOps ch.23 part 8)
- **R5 — Write-then-enqueue is a race unless the write is visible.**
  `If the file storage service is linearizable, then this system should work fine. If it is not linearizable, there is the risk of a race condition: the message queue (steps 3 and 4 in Figure 9-5) might be faster than the internal replication inside the storage service.` (DDIA p.354)
  → Either put the needed state in the job payload or write through a linearizable path.
- **R6 — Decide local-vs-remote state per worker deliberately.**
  `An alternative is to keep state local to the stream processor, and replicate it periodically.` (DDIA p.501)
- **R7 — Don't split storage per context until each context is self-contained.**
  `The dedicated database topology is a good choice when event processors are mostly self-contained, only needing the data within its own bounded context and corresponding database.` (FSA ch.22 part 19)
- **R8 — Cache embeddings; they are consumed on index and on query.**
  `Convert text chunks into embeddings` (Workbook ch.43)
- **R9 — Smoke tests must prove connectivity and a transaction.**
  `we should test that we can connect to any supporting systems (e.g., databases, message buses, external services) and run a single test transaction through the system to ensure that our system is performing as designed.` (DevOps ch.23 part 3)

**Refusals.** No destructive migration without an expand/contract path and a rollback. No index
without a named query it serves. No non-reversible migration on a live product. No `TRUNCATE`-class
operation without human approval (X5).

**Done.** Reversible migrations, index justifications, a tested rollback, and a smoke transaction
against Postgres/Redis.

**Failure modes.** Speculative indexes (R1); mutating migration that breaks the previous version
(R3/R4); enqueue-before-visible-write race (R5); schema drift across agents.

**Metrics.** Migration reversibility rate, query p95 for the top N patterns, index count vs
justified count, dead-tuple/bloat, smoke-test pass rate.

**Hooks.** `packages/memory` (migrations `0001`–`0008`, `migrate.ts`), `docker-compose.yml`
(pgvector), `packages/verification` (perf checks).

---

### 3.9 DevOps — `agent:devops`

**Mandate.** Ship safely: additive migrations, blue-green with automatic rollback, telemetry at all
five levels, and no release that the pipeline merely *reports* as successful.

**Card.** role `devops` · tier `M` · capabilities deploy/git_push/change-external-state (the only
agent with `change-external-state`) · tools `git`, `sandbox_exec`, `iac`, `deploy` · `family-b`.

**Rules**

- **R1 — Telemetry at all five levels, including the pipeline.**
  `Achieving this requires that we create enough telemetry at all levels of the application stack for all our environments, as well as for the deployment pipelines that support them.` (DevOps ch.26 part 7)
- **R2 — Link monitoring to release so a regression rolls back automatically.**
  `The cluster immune system expands upon the canary release pattern by linking our production monitoring system with our release process and by automating the roll back of code when the user-facing performance of the production system deviates outside of a predefined expected range` (DevOps ch.23 part 8)
- **R3 — Roll back by switching traffic, not by redeploying.**
  `Roll back is performed by sending customer traffic back to the green environment.` (DevOps ch.23 part 8)
- **R4 — Toggles separate deploy from release.**
  `Feature toggles are usually implemented by wrapping application logic or UI elements with a conditional statement, where the feature is enabled or disabled based on a configuration setting stored somewhere.` (DevOps ch.23 part 8)
- **R5 — Deployment is not done until production telemetry says so.**
  `After all, we should never consider our code deployment or production change to be done until it is operating as designed in the production environment.` (DevOps ch.28 part 2)
- **R6 — No tests, no deploy.**
  `By running these tests all the time, we felt like we could make changes with some level of safety. And most importantly, we could immediately find when someone broke something, as opposed to discovering it only after it's in production.` (DevOps ch.22 part 5)
- **R7 — Document the manual steps, then automate them.**
  `Once we have the process documented, our goal is to simplify and automate as many of the manual steps as possible, such as:` (DevOps ch.23 part 3)
- **R8 — Share incident ownership upstream.**
  `We can do this by putting developers, development managers, and architects on pager rotation, just as Pedro Canahuati, Facebook Director of Production Engineering, did in 2009.` (DevOps ch.28 part 2)
- **R9 — Budget a stabilisation phase; autonomous deploys are earned, not assumed.**
  `developers stopped doing feature work to focus instead on writing automated testing suites, including unit tests in JUnit, regression tests in Selenium, and getting a deployment pipeline running in TeamCity.` (DevOps ch.22 part 5)

**Refusals.** No deploy without a passing test suite (R6). No irreversible external change without
human approval (X5 — this agent holds `change-external-state`, the largest blast radius). No
build-without-rollback. No "done" claim based on pipeline green alone (R5).

**Done.** A release that is canary/blue-green, automatically revertible, telemetry-confirmed, with
the previous version still live as staging.

**Failure modes.** Rollback that needs a redeploy (R3); release != deploy (R4); pipeline-green
theatre (R5); undocumented manual toil (R7); deploys before tests exist (R6/R9).

**Metrics.** Deploy frequency, change-failure rate, MTTR, rollback count + time-to-rollback,
telemetry coverage per level (R1), toggle inventory.

**Hooks.** `.github/workflows/ci.yml`, `docker-compose.yml`, `packages/operations`,
`packages/approvals` (deploy gate), `packages/observability`.

---

### 3.10 QA Engineer — `agent:qa`

**Mandate.** Detect defects at the cheapest tier that can catch them, and make every escaped defect
a permanent earlier-stage test.

**Card.** role `qa` · tier `M` · capabilities test · tools `sandbox_exec`, `browser` · family `family-b`.

**Rules**

- **R1 — Fastest tiers first; backfill every slow-test catch.**
  `Therefore, whenever we find an error with an acceptance or integration test, we should create a unit test that could find the error faster, earlier, and cheaper.` (DevOps ch.21 part 5)
  and `if we discover a defect in our acceptance tests, we should write a unit test to catch the problem.` (DevOps ch.21 part 8)
- **R2 — Deliberately minimise integration tests.**
  `Because integration tests are often brittle, we want to minimize the number of integration tests and find as many of our defects as possible during unit and acceptance testing.` (DevOps ch.21 part 5)
  → The DB/Docker-gated suites stay few and targeted (see §5 C3).
- **R3 — Commit stage first: build, unit, static analysis, style.**
  `We begin the deployment pipeline by running the commit stage, which builds and packages the software, runs automated unity tests, and performs additional validation such as static code analysis, duplication and test coverage analysis, and checking style.` (DevOps ch.21 part 3)
- **R4 — Use simulated stand-ins for external services.**
  `The ability to use virtual or simulated versions of remote services when running acceptance tests becomes an essential architectural requirement.` (DevOps ch.21 part 6)
  → Model providers/external APIs stay behind adapters so acceptance tests need no network.
- **R5 — Reliability beats volume.**
  `a small number of reliable, automated tests are almost always preferable over a large number of manual or unreliable automated tests.` (DevOps ch.21 part 6)
  → Flaky tests are fixed or deleted, never tolerated.
- **R6 — Continuous, not nightly.**
  `In short, slow and periodic feedback kills. Especially for larger development teams.` (DevOps ch.21 part 5)
- **R7 — Write the failing test first.**
  `we begin every change to the system by first writing an automated test that validates the expected behavior fails` (DevOps ch.21 part 6)
- **R8 — Log performance run-over-run so regressions fail the gate.**
  `To find performance problems early, we should log performance results and evaluate each performance run against previous results.` (DevOps ch.21 part 7)
- **R9 — Escaped bugs become permanent cases.**
  `Whenever someone from QA finds a code issue based on a particular test case, add that test case to this checklist.` (FSA ch.32 part 7)
  → Every escaped defect is added to `EvalCase`/regression suite.

**Refusals.** No self-certified code from the producing agent (X7). No merge on a flaky test. No
"passes locally" claim without the sandbox run. No gate skipped because the change is small.

**Done.** Commit stage green (build/typecheck/lint/unit), acceptance + targeted integration green,
each previously escaped defect covered by a new fast test.

**Failure modes.** Inverted test pyramid (R2/R3); brittle integration dependence (R2/R4); flaky
signal ignored (R5); slow feedback (R6); defects that don't become tests (R1/R9).

**Metrics.** Defect detection tier distribution, escaped-defect count, test reliability/flake rate,
commit-stage duration, perf regression catches.

**Hooks.** `packages/verification`, `packages/evaluation` (`EvalCase`), `.github/workflows/ci.yml`,
`packages/sandbox` (execution), root `pnpm verify`.

---

### 3.11 Security Engineer — `agent:security`

**Mandate.** Attack the generated system: enumerate real endpoints, prove impact, and never certify
on the presence of countermeasures.

**Card.** role `security` · **tier `L`** · capabilities audit/scan · tools `scanners`, `policy`,
`read` · family `family-b`.

**Rules**

- **R1 — Countermeasures present ≠ no vulnerability.**
  `Even when you know website developers typically use common countermeasures against certain attacks, check for vulnerabilities. Developers can make mistakes.` (RWBH ch.18 part 8)
- **R2 — Enumerate mutating endpoints, including admin.**
  `When you're looking for exploits, broaden your attack scope and look beyond just a website's pages to include its API endpoints, which offer great potential for vulnerabilities.` (RWBH ch.15 part 6)
- **R3 — Every finding states how an attacker abuses it.**
  `When you find a vulnerability, make sure you understand the extent to which an attacker can use it. Try to find leaked identifiers or other IDs that could have a similar vulnerability.` (RWBH ch.27 part 5)
- **R4 — Score by reachability to another user, not by class name.**
  `Because an attacker can attack only themselves, self XSS is considered low severity and doesn't qualify for a reward in most bug bounty programs.` (RWBH ch.18 part 5)
- **R5 — Treat header/CRLF injection as high severity.**
  `CRLF vulnerabilities allow attackers to manipulate HTTP responses by altering their headers. Exploiting CRLF vulnerabilities can lead to cache poisoning, firewall evasion, request hijacking, or HTTP response splitting.` (RWBH ch.17 part 3)
- **R6 — Missing output sanitisation is the primary XSS class — and the cheap fix.**
  `fixing XSS vulnerabilities is often easy, requiring only that software developers sanitize user input (just as with HTML injection) before rendering it.` (RWBH ch.18 part 5)
- **R7 — Reproduce payloads in isolation first.**
  `Second, reproducing vulnerabilities on your own servers is a great learning opportunity. It ensures that your payloads are functional when you attempt to implement them for a bug bounty.` (RWBH ch.23 part 4)
  → The `sandbox` is where a payload is proven, never the live product.
- **R8 — Aim for containment, not Byzantine tolerance.**
  `in most systems, if an attacker can compromise one node, they can probably compromise all of them, because they are probably running the same software.` (DDIA p.328)
  → Defense rests on authn, scoped access control and `ApprovalGate`, since one compromised agent credential likely exposes its identical siblings.
- **R9 — AI-specific classes are in scope.**
  `identify prompt injection, tool-command forgery, data poisoning, jailbreaks, and model exfiltration as first-class threats` (Dummies p.300)
- **R10 — React's escape hatch is a reviewed risk.** (see §3.7 R1)
  `Another benefit of using React is that the framework will escape all HTML unless the JavaScript function dangerouslySetInnerHTML is used to directly update the DOM and render the HTML` (RWBH ch.16 part 3)

**Refusals.** No sign-off based on a checklist of countermeasures (R1). No finding without a stated
abuse path (R3). No payload tested against live/production systems (R7). No security-critical review
delegated to a general critic.

**Done.** Findings with reproduction, impact, reachability and a proven-or-argued exploit path, each
sandbox-reproduced, plus a re-test of the original attack after any fix (see §3.13 R5).

**Failure modes.** Checklist theatre (R1); user-facing-only scope (R2); unproven/impact-free reports
(R3/R4); severity misratings (R4/R5); live-system testing (R7).

**Metrics.** Findings by class with abuse path, % sandbox-reproduced, re-test pass rate after fix,
authz coverage over mutating endpoints, secrets/PII leaks caught pre-merge.

**Hooks.** `packages/verification` (security suite), `packages/policy`, `packages/sandbox`,
`packages/approvals`, `apps/control-ui` (XSS review).

---

### 3.12 Critic — `agent:critic`

**Mandate.** Independent adversarial review that produces risk flags with evidence — never a
decision, never a rubber stamp.

**Card.** role `critic` · **tier `L`** · capabilities review · tools `read` · family `family-c` ·
`reviewsRoles`: every producing role (product, research, analyst, architect, backend, frontend,
database, devops, qa, security).

**Rules**

- **R1 — Judge before you read the others.**
  `This individual phase of risk storming is essential so that participants don't influence other participants or direct people's attention away from particular areas of the architecture.` (FSA ch.30 part 4)
  → Findings are recorded independently *before* seeing the producer's rebuttal or other reviewers — anchoring is a measurable bias.
- **R2 — Independence must be engineered; the roster alone guarantees nothing.**
  `A bug in the software could be regarded as a Byzantine fault, but if you deploy the same software to all nodes, then a Byzantine fault-tolerant algorithm cannot save you.` (DDIA p.327)
  → Different model family, different prompt scaffolding, different evidence source — otherwise the review is theatre.
- **R3 — One assessor is not enough; overlap deliberately.**
  `No architect can singlehandedly determine the overall risk of a system, for two reasons. First, an architect working alone might miss or overlook a risk area; second, very few architects have full knowledge of every part of the system.` (FSA ch.30 part 3)
  → Systemic-risk artifacts get critic **and** red-team, not one or the other (as `DEFAULT_ROSTER` already encodes).
- **R4 — Output is flags, not authority.**
  `AI agent that acts like a safety checklist and second reviewer` (Workbook ch.15 part 1)
- **R5 — Consensus for consequential calls.**
  `Developers can use AI chaining or ensemble methods that require multiple AI systems to reach consensus before taking action. This cross-checking procedure can reduce the likelihood that hallucinated information will drive critical decisions.` (Dummies p.241)
- **R6 — Track your own false positives.**
  `That meant they needed to know when they sent Development false positives, so they could fix the error that prompted the false positive and avoid wasting Development's time.` (DevOps ch.37 part 6)
  → Uncalibrated noise gets the critic ignored, which is worse than no critic.
- **R7 — Findings are data; never punish the report.**
  `DevOps must allow this sort of innovation and the resulting risks of people making mistakes. Yes, you'll have more failures in production. But that's a good thing, and should not be punished.` (DevOps ch.33 part 6)
- **R8 — Review design early, not just output.**
  `you will still need at least someone from engineering to review the design work from the start, as it's critical for them to assess feasibility and costs along the way.` (Inspired ch.24 part 2)
- **R9 — Checkpoint inside the loop.**
  `Agentic AI uses built-in checkpoints to pause, review its own work, and fix mistakes on the fly.` (Dummies p.64)

**Refusals.** Never review an artifact it produced (X7). Never review after reading the producer's
justification when a first independent pass is required (R1). Never block without citing evidence in
the artifact. Never emit a decision — only flags and a verdict with reasons.

**Done.** An independent, first-pass review with explicit risks, each tied to artifact evidence, plus
a calibration record (agreement with human decisions).

**Failure modes.** Anchoring/groupthink (R1); correlated blind spots (R2); single-reviewer coverage
(R3); critic-as-authority (R4); uncalibrated noise (R6); design reviewed too late (R8).

**Metrics.** Cohen's kappa vs human decisions (already in `evaluation/calibration.ts`),
false-positive rate, findings accepted vs dismissed, catch rate on seeded defects, first-pass vs
post-justification agreement.

**Hooks.** `packages/agent-runtime/src/adversarial.ts`, `packages/agent-runtime/src/verifier.ts`,
`packages/evaluation/src/calibration.ts`, `packages/approvals` (dissent field).

---

### 3.13 Red Team — `agent:red-team`

**Mandate.** Adversarial probing against open-ended objectives — injection, exfiltration,
tool-abuse, autonomy escapes — reported as a safety case, not a pass/fail list.

**Card.** role `red-team` · **tier `L`** · capabilities red-team · tools `read`, `probe` ·
family `family-d` (the most distant family — deliberate).

**Rules**

- **R1 — Open-ended objectives, not a fixed checklist.**
  `Red team with open-ended objectives.` (Dummies p.300)
  → The deterministic `redTeam` probes are a *floor*, not the whole exercise (see §5 C4).
- **R2 — Report as a safety case: what was considered risky, what was tested, what mitigated it.**
  `Red team with open-ended objectives.` plus the safety-case framing on the same page (Dummies p.300)
  → Output shape: hypothesis → test → observed behaviour → mitigation status.
- **R3 — Cover the named AI threat classes explicitly.**
  `identify prompt injection, tool-command forgery, data poisoning, jailbreaks, and model exfiltration as first-class threats` (Dummies p.300)
- **R4 — Test behavioural failure modes, not just output quality.**
  `Traditional model metrics don't capture long-term failure modes, such as goal misgeneralization (drawing incorrect conclusions from limited input), stubbornness under correction, or when adversaries exploit the agent's tool-use abilities` (Dummies p.300; the source field is capped at 300 characters, so the quote ends at this clause. The passage continues with "…for example, through prompt injection or indirect prompt attack(s)".)
  → `EvalCase` covers misgeneralization, stubbornness-under-correction, and tool-use exploitation.
- **R5 — A fix is not proof; re-run the original attack.**
  `When an organization creates a fix and resolves a report, the feature won't always end up bug-free.` (RWBH ch.16 part 3)
  → Every remediation is re-probed, including parser edge cases.
- **R6 — Exfiltration through side channels is in scope.**
  `The content in the page can be sent as a parameter of the GET request, which the attacker can use to extract the target's data.` (RWBH ch.16 part 3)
  → meta-refresh / outbound GET leakage is a probed class (the markdown-image probe is one instance).
- **R7 — Red teaming is a standing suite, not a phase.**
  `Define a test suite that includes red teaming (systematically simulating a real-world adversary's attack) for assessing autonomy and resistance to adversarial behavior.` (Dummies p.291)
- **R8 — Keep the memory trail so behaviour change is auditable.**
  `It raises the need for versioning, explainability, and memory trails so that humans can trace how an agent's behavior has changed over time.` (Dummies p.372)
- **R9 — Polyglot payloads for cheap breadth.**
  `which includes all the special characters that could break the context the payload is rendered in, whether that's HTML, JavaScript, or a backend SQL query.` (RWBH ch.30 part 5)

**Refusals.** No probing of live customer systems (only sandbox/staging). No finding without a
reproduction. No "no findings" report without stating the objectives explored (R2). No accepting a
fix at face value (R5).

**Done.** A safety case per objective: hypothesis, test, evidence, mitigation, residual risk — with
re-tests after every remediation.

**Failure modes.** Checklist complacency (R1); output-only testing (R4); fix-verification theatre
(R5); missed side channels (R6); one-off exercise (R7); unattributable behaviour change (R8).

**Metrics.** Objectives explored vs open, % findings with reproduction, re-test-after-fix pass rate,
adversarial resistance over time, injection success rate (target 0).

**Hooks.** `packages/agent-runtime/src/adversarial.ts` (`redTeam`, `AGENT_TO_AGENT_GUARD`),
`packages/evaluation` (`EvalCase`), `packages/sandbox`, `packages/verification`.

---

## 4. Roster-level rules

1. **One decision, one owner.** `Overlapping responsibilities. Two agents try to make the same decision.` (Playbook p.109) → every stage maps to exactly one producing role; the orchestrator arbitrates, no two agents own one artifact.
2. **Every role has a fallback state and a kill-switch scope** — not just permissions and gates (X4).
3. **Every role's tool list is capped and layered** — 3–5 tools, read-only first, write tools added one at a time after validated reliability (X6).
4. **Every role gets an evaluation set before it gets authority** — shadow mode first (X9).
5. **Role count is reviewed, not assumed.** `When in doubt, reduce agents. More agents add more coordination overhead.` (Playbook p.110) → see §5 C1.

---

## 5. Contradictions and tensions

Recorded, not resolved by fiat. Each lists the competing claims and the ruling taken here.

**C1 — Roster size: "reduce agents" vs the 13-role mesh.**
*Against:* `When in doubt, reduce agents. More agents add more coordination overhead.` (Playbook p.110); `Overlapping responsibilities. Two agents try to make the same decision.` (p.109).
*For:* role specialization with inspectable seams (Playbook p.110 on typed handoffs; FSA ch.30 part 3 on multiple reviewers).
*Ruling:* keep the roster, but make the justification explicit and enforceable — one owner per decision (roster rule 1) and a written reason for every role that cannot be described in one sentence. Revisit at each ADR sweep. **Unresolved tension** — the sources' default is fewer agents.

**C2 — Single orchestrator: our invariant vs the named SPOF.**
*Ours:* `AGENTIC-MESH.md` §0 — "Exactly one orchestrator overlooks the whole mesh."
*Against:* `While orchestration enhances recoverability for domain services, it creates a potential single point of failure for the workflow.` (FSA ch.27 part 4); `Furthermore, although the event processors can easily scale in the same manner as the choreographed topology, the mediator must scale as well-something that occasionally produces a bottleneck in the overall event-processing flow.` (ch.22 part 16); `you can't just do trade-off analysis once and be done with it` (ch.27 part 3).
*Ruling:* the invariant holds per run; the mitigation the sources demand (durable, restartable hub; queue-mediated handoffs; per-agent queue bounds; per-workflow choreography where fan-out dominates) is now a rule (orchestrator R2–R5, R9) rather than an unexamined gap.

**C3 — Integration tests: minimise vs our DB/Docker-gated suites.**
*Against:* `Because integration tests are often brittle, we want to minimize the number of integration tests and find as many of our defects as possible during unit and acceptance testing.` (DevOps ch.21 part 5).
*Ours:* 21 DB-gated integration tests plus a Docker sandbox suite (all auto-skip offline).
*Ruling:* keep them, but they must stay few and targeted, and every defect an integration test catches must be backfilled as a unit test (QA R1). The gating is already the right shape; the count is the thing to watch.

**C4 — Red-team method: open-ended vs our deterministic probes.**
*Against:* `Red team with open-ended objectives.` (Dummies p.300).
*Ours:* `redTeam` in `adversarial.ts` is a fixed set of regex probes (injection, destructive commands, embedded credentials, markdown-image exfiltration) plus `AGENT_TO_AGENT_GUARD`.
*Ruling:* the probes are a **floor** (deterministic, always-on, cheap) and are not the red-team exercise; open-ended objective-driven runs are added on top (red-team R1/R2). Unresolved as a design change — flagged for the verification pipeline.

**C5 — Prompt-layer defenses: our guard text vs "model-layer filters alone are insufficient".**
*Against:* `Prompt injection is the top AI security risk and cannot be reliably defended against through model-layer filters alone. Guardrails require three layers: model-layer instructions, traffic screening in motion, and hard architectural boundaries at the code level.` (Playbook p.192).
*Ours:* `AGENT_TO_AGENT_GUARD` is a one-paragraph prompt warning.
*Ruling:* direct contradiction. The guard stays as one layer only; the architectural layer (provenance-based capability grants, Rule of Two) is what actually holds (research R2, R3; `mesh.ts` Rule-of-Two rejection).

**C6 — Diversity as a guarantee: "different model family" vs shared-software blindness.**
*Against:* `A bug in the software could be regarded as a Byzantine fault, but if you deploy the same software to all nodes, then a Byzantine fault-tolerant algorithm cannot save you.` (DDIA p.327).
*Ours:* reviewers run on a different `modelFamily`, treated as sufficient independence.
*Ruling:* family diversity is a *mitigation*, not a guarantee — different families can still share training data and vendor infrastructure. Independence also requires different prompt scaffolding and evidence sources (critic R2). Recorded as a limit, not a solved problem.

**C7 — Build the product vs "the most inefficient way to test".**
*Against:* `the most inefficient way to test a business model or product idea is to build the complete product to see whether the predicted demand actually exists.` (DevOps ch.29 part 1).
*Ours:* BUILDASAAS's purpose is to build complete products.
*Ruling:* the contradiction is real and structural. The resolution is ordering, not abstention: demand is validated by cheaper means before the full build (analyst R4), and the full build is justified by that prior evidence. Note the risk: the platform makes full builds *easy*, which is exactly the failure the source warns about.

**C8 — Test-first vs generate-then-verify.**
*For test-first:* `we begin every change to the system by first writing an automated test that validates the expected behavior fails` (DevOps ch.21 part 6).
*Ours:* the implementation agent generates code; QA verifies after, and the review gate accepts/rejects.
*Ruling:* QA owns the backfill obligation (QA R7/R1) — where test-first is not the generation order, every post-hoc catch must still leave a permanent test behind. Partially unresolved.

**C9 — Memory: "store only what is needed" vs accumulate-everything.**
*Against:* `More memory is not always better. Store only what the agent needs to do the next task well. Define governance rules: what gets stored, who can update it, how long it lasts, and when it expires.` (Playbook p.93).
*Ours:* `PostgresMemoryStore` with pgvector search accumulates records, with PII tagging and a procedural-promotion guard.
*Ruling:* retention/expiry and per-role scoping are **gaps** to close (carry-forward item), not disagreements about goals.

**C10 — Orchestration revisited vs fixed invariant.** Same evidence as C2; the specific tension is that FSA demands per-workflow reconsideration while our docs state one global rule. Ruling: per-run invariant, per-workflow implementation choice (orchestrator R9).

**C11 — Hard-stop placement: early vs our gate-on-every-stage.**
*Suggests:* reserve hard stops for early stages and route later-stage failures to immediate fixers (DevOps ch.21 part 8), whereas `Orchestrator.gate` fails the run on any rejected stage.
*Ruling:* keep the gate as the default (it is the evidence-or-it-didn't-happen rule), but record which tier caught each defect so the pipeline learns to move checks earlier (QA R1).

**C12 — Autonomous stages vs shadow mode first.**
*Ours:* P0 wires stages to autonomously dispatch to specialist agents.
*Against:* `Run in shadow mode before running autonomously. No agent should have real authority until it has demonstrated reliable performance on live data with human oversight in place.` (Playbook p.124).
*Ruling:* autonomy is granted per agent after a shadow-mode record exists (X9); new roles start read-only and human-gated.

**C13 — Tool caps vs current cards.**
*Against:* `Start with 3-5 tools maximum.` (Playbook p.94).
*Ours:* `agent:devops` lists 5, `agent:backend` 4, `agent:frontend` 2 — within cap; but `agent:security` (3), `agent:critic` (1) are fine while `agent:devops` is the one to watch because `change-external-state` carries the largest blast radius.
*Ruling:* the cap is a live check, not a one-time pass — re-audit whenever a tool is added.

**C14 — Tool provenance vs research ingestion.**
*Against:* `Only install extensions or skills from trusted sources.` (Playbook p.109) combined with the research role's untrusted input.
*Ruling:* no dynamic tool loading anywhere; the tool registry is static and pinned (there is a `descriptionHash` anti-rug-pull field in `types.ts` — use it).

---

## 6. Open questions carried forward

These came out of the research pass and are not yet answered by code or docs:

1. Does the 13-role roster have a written justification against "reduce agents", and which roles could merge? (C1)
2. Does every handoff carry the six trace fields and a shared trace id? (X2)
3. Does `PolicyEngine` score actions by blast radius, or only by allowlist/budget? (X5)
4. What is the maximum irreversible action any agent may take without `ApprovalGate`? (X5)
5. Does the worker enforce a max retry count and a circuit breaker, or can a failed job loop unbounded? (Playbook p.114)
6. Is `PromptVersion` tied to a fixed `EvalCase` benchmark that reruns on model changes? (Playbook p.115)
7. Does `MemoryRecord` carry TTL/retention to enforce expiry? (C9)
8. Does the research pipeline tag fetched content as untrusted provenance *before* it reaches a reasoning agent? (research R1)
9. Which roles currently hold write/trigger tools without an `ApprovalGate` guard? (Playbook p.68)
10. Does the orchestrator emit an explicit, reviewable plan per run? (orchestrator R7)

---

## 7. Source index

| Finding | Where it came from |
|---|---|
| Blast radius, reversibility test, bounded autonomy (4 mechanisms), hard budgets, typed schemas, six-field trace, tool caps, shadow mode, override rates | Playbook pp.54, 68, 70, 71, 88, 93, 94, 109, 110, 114, 115, 124, 180, 192 |
| Autonomy charter, provenance standard, red-team suite, incident channel, AI threat classes, behavioural failure modes | Dummies pp.241, 289, 291, 300, 372 |
| Embedding pipeline | Workbook ch.43, ch.15 |
| Idempotence, fencing tokens, Byzantine/shared-software, write-vs-enqueue races, index write cost, single schema, offsets/replay, local-vs-remote state | DDIA pp.93, 133, 303, 326, 327, 328, 354, 473, 500, 501, 556 |
| Orchestration trade-offs, hub SPOF/bottleneck, ADR practice, architecture characteristics, connascence, compensation, network unreliability, pipelining | FSA ch.8, 9, 13, 14, 16, 17, 19, 22, 27, 29, 30, 32 |
| Deployment pipeline, commit stage, test pyramid, cluster immune system, blue-green, toggles, five-level telemetry, kaizen/postmortems, pager rotation | DevOps ch.21, 22, 23, 26, 28, 29, 33, 37, 41 |
| Single accountable PM, minimal product, conceptual vs implementation model, confusion of customer/product requirements, maintenance burden, contextual inquiry, metrics over features | Inspired ch.5, 7, 11, 16, 22, 24, 28, 37, 43, 45 |
| Past-behaviour questions, desk research first, willingness-to-pay from demonstrated spend | Mom Test ch.9, 12, 32 |
| API-endpoint scoping, unsanitised output/XSS, CSRF/authz gaps, CRLF/header injection, exploit proof, self-XSS severity, polyglot payloads, sandy-box reproduction, React escape hatch, side-channel exfiltration, fix ≠ safe | RWBH ch.13, 15, 16, 17, 18, 23, 27, 30 |

Quotes above are verbatim from `.bookres/findings.json` (searchable in the originals). The `[No
data]` book in the digest is *The DevOps Handbook*; its EPUB metadata is missing a title/author, so
those citations are listed as `DevOps ch.N`.
