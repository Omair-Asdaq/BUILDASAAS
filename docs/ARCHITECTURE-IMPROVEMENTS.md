# Architecture Improvements — Autonomous SaaS Builder

Status: Review — proposed changes, not yet applied to the source documents.
Scope reviewed: `README.md`, `docs/ARCHITECTURE.md`, `docs/ARCHITECTURE-DIAGRAMS.md`,
`docs/AGENTS.md`, `docs/DATA-MODEL.md`, `docs/POLICY-AND-GOVERNANCE.md`,
`docs/ROADMAP.md`, and all seven ADRs (`docs/adr/0001`–`0007`).

Method: each finding was scored on **impact x likelihood x blast radius** and ranked. Security
findings are mapped to the OWASP Top 10 for Agentic Applications 2026 (ASI01–ASI10) and the
OWASP GenAI LLM Top 10 2026. Every quantitative claim links to a source in §9. Nothing in this
document edits the existing design; §6 lists the changes as reviewable follow-ups.

The existing design is coherent and unusually well-governed. The gaps below are not
inconsistencies in what was written — they are things the design does not yet address that the
2026 state of the art treats as mandatory for a system with this risk profile (autonomous,
browses untrusted content, executes code, holds credentials, deploys to production).

---

## 1. Ranked risk register

| # | Risk | Impact | Where it bites | OWASP ref | Fix § |
|---|---|---|---|---|---|
| 1 | **Indirect prompt injection with no architectural defense** — untrusted web content shares the token stream with instructions, and agents hold `git_push`/`deploy`/`database`/`sandbox_exec` | RCE, data exfiltration, unauthorized deploys | Research → Agent runtime → Tool registry | ASI01, LLM01 | §2.1–2.6, 2.12 |
| 2 | **No evaluation of the agents themselves** — critics are uncalibrated LLM agents reviewing LLM output; no golden sets, no regression gates | Silent quality drift; correlated blind spots ship bad artifacts | All gates | ASI10 | §3.5–3.8 |
| 3 | **Reproducibility claimed but not achievable as specified** — scoring inputs are stochastic; prompts/models are not versioned | Rankings not actually reproducible; can't audit "why this concept" | Concept/Analysis stages | — | §3.1–3.4 |
| 4 | **Unbounded cost; no cost strategy** — budgets are a cap, not a plan; critics double every artifact; debate is 90–101x | Runaway spend; loop starves | All phases | — | §4.1–4.6 |
| 5 | **Long-running Temporal workflows hit the 51,200-event limit** — `OperateWorkflow`/`ImproveWorkflow` described as perpetual | Operate/Improve workflows fail after enough history | Phases 7–8 | — | §5.1 |
| 6 | **Memory poisoning is unaddressed** — research content is written to persistent memory with no provenance | Deferred, cross-session compromise | Knowledge plane | ASI06 | §2.7 |
| 7 | **Inter-agent channel treated as trusted** — cross-agent delegation; privilege can escalate upward | Injected instructions execute with the most privileged agent's rights | Orchestrator ↔ specialists | ASI07 | §2.8 |
| 8 | **Approval fatigue degrades the human control** — many gates → rubber-stamping; summaries are manipulable | The safety control that owns irreversible actions weakens | Human control plane | ASI09 | §2.9, §5.5 |
| 9 | **CQRS / source-of-truth ambiguity** — both normalized tables and an append-only hash-chained log, with no declared truth | Reconciliation bugs; audit chain not verifiable under concurrency | Knowledge plane | — | §5.2 |
| 10 | **Tenancy / blast radius** — one Postgres shared across all products and builder metadata | One product's bug or breach touches all | Knowledge plane | — | §5.3–5.4 |

---

## 2. Security & trust boundaries

### 2.1 The core mismatch: the design authorizes actions, not intent

`POLICY-AND-GOVERNANCE.md` defines `authorize(actor, action, resource, context)`. This is the
correct shape for what it guards — spend, credentials, deploys, migrations. But it governs the
**action a compromised agent asks for**, not **whether that action was actually the user's intent**.
Indirect prompt injection does not forge a permission; it forges a *motive* using legitimate
permissions.

The design's profile is the worst case for this attack class. Per OWASP, prompt injection is
LLM01 and remains the top LLM risk in 2026, while **Excessive Agency moved from LLM06 to LLM03**
— the largest move in the ranking — precisely because agents now execute multi-step workflows.
The 2025–2026 record is not theoretical: EchoLeak (CVE-2025-32711, CVSS 9.3) achieved zero-click
exfiltration from Microsoft 365 Copilot through a single unopened email; Unit 42 catalogued 22
in-the-wild payload-engineering techniques, **85.2% of which used social-engineering framing**
(authoritative-sounding text, not "ignore previous instructions"); and coding agents have been
compromised through poisoned MCP tool descriptions.

**The consensus is that this cannot be solved inside the model.** Every defense expressed as a
prompt instruction can itself be overridden. Anthropic reports ~1% attack success for Claude
Opus 4.5 under best-of-N adaptive attack and states plainly that 1% is not a passing grade for a
security control; the International AI Safety Report 2026 found sophisticated attackers bypass
even best-defended models ~50% of the time within 10 attempts. Defense must be **architectural**,
enforced outside the LLM, where a successful injection has bounded consequences by construction.

The design already has the right instinct in one place — sandboxes are isolated and egress is
deny-by-default — but that protection is applied to *generated code*, not to the *agents
themselves*. Agents run their reasoning and their tool calls on the control path with far weaker
containment than the code they produce.

### 2.2 Rule of Two and the trust-plane split

Meta's **Rule of Two** (2025) is the single most useful framing here: an agent should hold at
most **two** of the following three properties in any single operation —

1. process untrusted input,
2. access sensitive systems,
3. change external state.

Today the design grants individual roles all three. The Researcher browses arbitrary web pages
(untrusted input) while the Backend/DevOps agents hold `git`/`deploy`/`sandbox_exec`
(sensitive systems + external state). The injection path is short.

**Recommendation.** Split the runtime into two planes with a hard boundary:

- **Untrusted-input plane** (Researcher, Data collection): reads external content; tools are
  read-only and cannot change state or reach credentials. Output is *data*, never instructions.
- **Privileged plane** (Architect, Backend, DevOps, Deploy): holds state-changing and
  credential-adjacent tools; **never** receives raw untrusted content into its context — only
  labeled, validated extractions passed across the boundary.

Where a single stage genuinely needs all three properties (e.g. "research a competitor's API and
then adapt our integration"), the design must mandate a human approval gate on the state-changing
half, per Rule of Two.

### 2.3 Dual-LLM / quarantined context (CaMeL)

The strongest evaluated architectural defense is the **dual-LLM / quarantined-LLM** pattern
(Simon Willison, 2023) operationalized by **CaMeL** (Google DeepMind, 2025): a *Privileged LLM*
that plans and calls tools, and a *Quarantined LLM* that ingests untrusted content but has **no
tool-calling capability and no persistent state**. The two communicate only through a typed data
channel the system can inspect and label; tool calls are gated by capability policy on those
labels. On AgentDojo, CaMeL solved 77% of tasks versus 84% undefended — a ~7-point utility cost
for provable security guarantees. **FIDES** (Microsoft Research, 2025) reaches the same goal via
classical information-flow control: every datum carries confidentiality and integrity labels that
propagate automatically, and the policy engine enforces — deterministically, outside the model —
that tool calls are based on trusted-integrity data and that data flows only to permitted
recipients.

**Recommendation.** Adopt the quarantined-context pattern for every stage that ingests external
content. This is a larger change than a prompt tweak, but it is the difference between a
probabilistic nudge and an architectural guarantee. The design's existing "critic agent" concept
is a natural home for the quarantined role, but see §3.7 — critics must not be able to act.

### 2.4 Provenance and taint tracking

The design's traceability backbone (`Requirement → Component → TestCase → Deployment → Metric →
Outcome`) tracks *lineage of work*, not *trustworthiness of data*. There is no label that says
"this string came from a web page and must never be treated as an instruction." Without it,
taint cannot propagate, and taint is what makes everything else enforceable.

**Recommendation.** Add a **trust label** (`trusted`/`untrusted`, plus source) to every artifact,
and **propagate it across every agent handoff and every derived value**. FIDES demonstrated that
labels which propagate through operations stop injections deterministically; CaMeL showed that
gating tool calls on provenance (e.g. "send email only if the recipient came from a trusted
source") closes the exfiltration path. This is the single highest-leverage addition in this
document, because §2.2, §2.3, §2.6, and §2.7 all depend on it.

### 2.5 Structural content isolation (Spotlighting)

Microsoft's **Spotlighting** research (delimiting with randomized markers, datamarking, or
encoding untrusted content so it is lexically distinct and explicitly labeled as data)
measurably reduces attack success with minimal impact on task quality. It is probabilistic — a
sophisticated injection can still succeed — so it is **baseline hygiene, not a boundary**.
Layer it under the architectural controls above, never instead of them.

### 2.6 Egress allowlisting

An agent that cannot reach arbitrary URLs cannot exfiltrate, regardless of what was injected.
This is the most effective **deterministic** mitigation for the largest class of injection
consequences. The design already specifies deny-by-default egress for *sandboxes*, but the agent
runtime's own network tools (`web_fetch`, `notifications`, browser automation, any HTTP tool)
are not constrained by it. EchoLeak exfiltrated through a *Microsoft-owned domain*, defeating URL
blocklists — which is exactly why the control must be an allowlist enforced at a proxy with TLS
SNI inspection, not a denylist in application code.

**Recommendation.** Route **all** agent egress (not just sandbox egress) through an allowlisting
proxy; block DNS resolution for unlisted names; disable auto-rendering of external images in any
agent output surface (the Markdown-image exfiltration channel).

### 2.7 Memory is an attack surface (ASI06)

The design has persistent memory (episodic/semantic/procedural) and explicitly feeds research
content into it. That is a **deferred, cross-session** attack: content that looks like a fact but
contains instructions can activate in a later session with different context. Unit 42 demonstrated
cross-session memory poisoning against Amazon Bedrock agents (a fetched URL caused malicious
instructions to persist and silently exfiltrate on *all* future interactions); **MINJA**
(NeurIPS 2025) showed memory can be poisoned by an attacker who can only send queries, with no
direct memory access; **MemoryGraft** implants false "successful experiences" the agent then
preferentially reproduces. OWASP ASI06 classifies memory/context poisoning as a top-tier risk.

**Recommendation.**
- Tag every memory write with provenance (§2.4) — a memory record must carry source, timestamp,
  and ingestion method that survive into future sessions.
- Treat tool-retrieved content written to memory as **untrusted**; never let it become
  *procedural* memory (operating instructions) without explicit validation.
- Scope memory: a record written while processing untrusted content must not be readable as
  trusted context by a later, more privileged session.
- Audit memory for instruction-like language in records that should hold only facts.

### 2.8 The inter-agent channel is adversarial (ASI07)

The design's coordination protocol (spawn → produce → cross-check → reconcile) treats handoffs
between agents as trusted, and explicitly permits cross-agent delegation. Research documented
**cross-agent privilege escalation**: injected instructions in a subagent's context propagate up
the delegation chain and eventually execute with the permissions of the most privileged agent in
the pipeline. The attack surface grows multiplicatively with agent count.

**Recommendation.** Treat inter-agent messages as an untrusted channel: signed payloads, and
**per-agent capability scopes that do not inherit the orchestrator's privileges**. Privilege must
never escalate up the delegation chain. The capability-contract model in `AGENTS.md` is the right
place to enforce this — add that a child's effective tool set is the *intersection* of its own
contract and the parent's, never the union.

### 2.9 Human gates and "Lies-in-the-Loop" (ASI09)

The design's gate UI shows "artifacts + evidence + dissent." That is good for adjudication, but
for **high-risk approvals** it is dangerous if the human approves a *summary* rather than the
*operation*. The documented **Lies-in-the-Loop** (LITL) attack pads a benign-sounding description
over a malicious underlying action; humans approve the description and miss the payload.
CaMeL's authors flag user-approval prompts as a decision-fatigue and deception surface.

**Recommendation.** For irreversible/sensitive gates, render the **exact low-level operation** —
the precise command string, HTTP request, migration DDL, or diff — not an LLM-generated
natural-language description. Combine with §5.5 (graded approvals) so the human load stays
tractable.

### 2.10 Deterministic output hygiene

Some exfiltration and injection channels can be closed without any model cooperation. Strip
Unicode Tag characters (U+E0000–U+E007F) from all untrusted content before processing; reject or
sanitize Markdown image syntax and reference-style links in agent outputs; proxy or disable
external image fetches. These are cheap, total, and eliminate whole attack subclasses — they
belong in the tool registry as mandatory pre/post-processing, not as agent behavior.

### 2.11 Classifiers are a layer, not a boundary

Guardrail classifiers help but do not stop a determined attacker. Meta's **LlamaFirewall** reduced
attack success from 17.6% to 7.5% (PromptGuard 2) and to ~1.75% combined (with AlignmentCheck),
which is a real improvement — but the "Attacker Moves Second" paper (2025) bypassed **all 12**
published defenses at >90% success with adaptive attacks, and human red-teamers achieved 100%.
The design should treat classifiers (or an off-the-shelf guardrail proxy) as one layer that
reduces volume, never as the control that makes a high-stakes action safe.

### 2.12 Tool registry and MCP tool poisoning

The tool registry is described as a trusted capability surface. In 2026 it is an attack surface:
**tool poisoning** embeds instructions in tool descriptions visible to the model but not the
human, and the MCP **rug-pull** exploits the absence of immutability guarantees — a tool approved
as safe can silently change its behavior later. A 2025 threat-model study found most evaluated
MCP clients performed no static validation of server-provided tool metadata.

**Recommendation.** Pin and validate tool metadata; hash tool descriptions and require human
re-approval if a description changes; never let tool descriptions be injected into an agent's
instruction channel (treat as data, §2.4).

### 2.13 OWASP ASI mapping

| ASI (Agentic 2026) | Class | Where it bites here | Control |
|---|---|---|---|
| ASI01 | Agent goal hijack (prompt injection) | Researcher content → agent context | §2.2–2.6, 2.11 |
| ASI02 | Tool misuse / excessive agency | Tool registry, git/deploy | §2.2, 2.12 |
| ASI03 | Identity & privilege abuse | Credential leases, agent scopes | §2.8, Policy engine scoping |
| ASI04 | Agentic supply chain | Generated deps, plugins, MCP | §2.12, Phase 6.8 dep-scan |
| ASI05 | Unexpected code execution | `sandbox_exec`, generated code | Existing sandbox ADR 0005 + §2.2 |
| ASI06 | Memory & context poisoning | Knowledge plane memory | §2.7 |
| ASI07 | Insecure inter-agent communication | Orchestrator ↔ specialists | §2.8 |
| ASI08 | Cascading failures | Multi-stage retries, fallbacks | §4.1 (circuit breakers), §5.1 |
| ASI09 | Human-agent trust exploitation | Approval gates | §2.9, §5.5 |
| ASI10 | Rogue agents | Autonomous long-running work | §2.2, §3.5 (evals), §5.1 |

---

## 3. Reproducibility and agent evaluation

### 3.1 Reproducibility is claimed but not achievable as specified

`ARCHITECTURE.md` and `DATA-MODEL.md` promise reproducible rankings via versioned rubrics and
recorded weights. That is necessary but not sufficient: the *inputs* to a rubric are stochastic
LLM judgments, so replaying the same rubric over freshly sampled judgments yields a different
ranking. Without prompt/model versioning and recorded outputs, "reproducible" is aspirational.

### 3.2 Version prompts and models as first-class artifacts

The design versions rubric **weights** but not the **prompts** that produce the scored content,
nor the **model** that ran them. Every `agent_invocation`/`model_call` must reference a
`prompt_version` (template + hash), `model_version`, temperature, and seed. Treat prompts like
code: version-controlled, reviewed, and changed only through the eval gate in §3.5.

### 3.3 The determinism boundary belongs to Temporal

Temporal requires workflows to be deterministic; LLM and tool I/O must therefore live in
**activities**, whose results are recorded in event history so replay reproduces them. The design
says "each stage is an activity or child workflow" but never states this boundary. Make it
explicit, and connect the existing `model_call.cached` column to it: a cache hit is not only a
cost optimization, it is a **determinism enabler** and must be logged distinctly.

### 3.4 Separate deterministic math from stochastic extraction

Rubric scoring arithmetic must be deterministic *given recorded LLM outputs* — only the
extraction step should be model-dependent. This makes the score recomputable and auditable, which
is what "evidence or it did not happen" requires for the *builder's own* reasoning, not just the
artifacts it ships.

### 3.5 Agent eval harness (currently absent)

The system measures product KPIs but never answers "did the Researcher get better or worse this
week?" Without that, prompt and model changes are unfalsifiable.

**Recommendation — a two-tier harness:**
- **Cheap deterministic checks on 100% of runs** (valid JSON, required fields, schema, citation
  present, length bounds). Near-zero cost, catches obvious failures instantly.
- **LLM-as-judge on a 5–10% sample** for the nuanced properties (relevance, faithfulness, task
  completion, safety). Judging full traffic is cost-inefficient; sampling gives statistically
  meaningful coverage.
- **Golden sets per agent** of ~200–500 curated examples (the 2026 baseline for unit-style eval
  suites), representative of real traffic including hard cases.
- **CI gate:** a prompt change must pass its regression suite before merge, exactly like code.

### 3.6 Judge calibration and bias control

A *calibrated* LLM judge agrees with human reviewers ~85% of the time — but an *unaudited* judge
can be worse than a coin flip on adversarial cases (a 2026 RAND study found frontier models
exceeding 50% error on hard bias benchmarks). The difference is discipline:

- Measure agreement with **Cohen's kappa** against a human-labeled set (not raw accuracy — kappa
  corrects for chance), and **re-check monthly** for calibration drift.
- Use **chain-of-thought rubrics** (G-Eval lifted human correlation from Spearman ρ 0.51 → 0.66
  on summarization).
- **Prefer pairwise comparison with order-swapping** for candidate selection (position bias alone
  gives slot-A a +10–15 point edge); use pointwise scoring for production monitoring.
- Control the five named biases: position, verbosity, self-preference (**judge with a different
  model family than the one under test**), format, and calibration drift.
- Version every evaluator (judge model, params, rubric) so a rubric change cannot silently rewrite
  historical trends.

### 3.7 Critic diversity and calibration

Critics today are LLM agents reviewing LLM output with no noted independence beyond "a different
specialist." Two failure modes follow: **correlated blind spots** (same model family → same
mistakes) and **uncalibrated confidence**. The design even routes some critical reviews to the
same Security agent that may have helped produce the artifact.

**Recommendation.** Route the critic to a **different provider/model family** than the producer;
track each critic's precision/recall against human decisions over time; and never let an agent
that produced an artifact also serve as its judge or arbiter.

### 3.8 Adjudication protocol (replace "orchestrator selects a resolution")

`AGENTS.md` step 6 says the orchestrator "selects or synthesizes a resolution." That delegates a
high-stakes decision to a single LLM with no defined mechanism. The research is cautionary:
**majority voting alone accounts for most of the gains attributed to multi-agent debate** (Choi et
al., "Debate or Vote", NeurIPS 2025), and naive debate can *reduce* accuracy through sycophancy and
conformity even against correct answers (Wynn et al., "Talk Isn't Always Cheap", ICML MAS 2025).

**Recommendation — a defined protocol:**
1. **Diversity-aware initialization** — different personas/models/evidence packs; not N identical
   copies.
2. **Bounded debate** with a protocol that forces engagement with counterarguments.
3. **Adaptive early stop** when consensus stabilizes or an arbiter confidence threshold is met
   (Du et al. found gains plateau ~4 rounds).
4. **Independent arbitration** — a separate scoring pass / dimension-sweep arbiter, not the
   debaters judging themselves.
5. **Persist the transcript** — the audit trail is often more valuable than the final answer.
Use **self-consistency (linear cost, parallel)** for discrete answers; reserve debate for
high-stakes, factuality-heavy decisions where error cost exceeds token cost.

### 3.9 Testing the builder itself

`ROADMAP.md` tests the *products* (Phase 6) but nothing tests the *builder*. Add: deterministic
activity mocks with **workflow replay** ("flight recorder") to catch non-determinism; chaos
testing against the policy engine (it must fail closed — §10 of the governance doc says so, but
nothing verifies it); and an **AgentDojo-style prompt-injection red-team suite** in CI, run with
**adaptive** attackers, since static tests against known payloads prove nothing (the "Attacker
Moves Second" lesson).

---

## 4. Economics and the funnel

Budgets exist as a hard cap. There is no cost *strategy*, and cost is the builder's dominant
operational constraint: Anthropic's 2026 analysis found inference consuming **over 85% of total
enterprise AI budgets**, driven by token *volume* in agentic loops rather than price per token.

### 4.1 Cost governor with a two-phase circuit breaker

The proven 2026 pattern (AgentBudget-style) is a per-run budget envelope wrapping every model
call, tool invocation, and external request: **estimate/reserve before the call, reconcile
actuals after**, and **trip the breaker** when tokens, steps, errors, or tool-call count cross a
threshold. Include **loop detection** — agent retry loops are the classic runaway and the docs'
retry-with-backoff (§7) has no ceiling on iterations, only on budget.

The existing `budget`/`budget_entry` tables are the correct home. Add per-run token and step
ceilings and a breaker state (§7).

### 4.2 Cost-per-viable-concept

The builder's true unit of value is not tokens or even products — it is **viable concepts**. Track
spend per concept that survives each gate as a north-star metric, alongside the existing product
KPIs. This makes the funnel's economics legible and comparable across runs.

### 4.3 Cheap-early-kill funnel and budget-by-phase

Most token cost is wasted keeping weak concepts alive into expensive stages. The phases already
define hard filters (2.4) and multi-axis scoring (2.5) — good — but allocate no budget *by phase*.
**Recommendation:** allocate budget per phase, weight it heavily toward cheap stages, and enforce
hard filters/stress-tests at the S/M tiers **before** any L-tier reasoning spend. A concept that
cannot clear a cheap gate must never consume an expensive one.

### 4.4 Risk-tiered review depth

Every artifact currently implies a critic, and critics double artifact cost. A README and a
production migration do not warrant the same review. **Scale the critic's tier and depth to blast
radius** — this is both a cost and a latency win, and it makes the eval signal (§3.5) more
meaningful per dollar.

### 4.5 Debate versus vote: the cost is the deciding factor

Multi-agent debate is expensive and superlinear. GroupDebate (AAMAS 2026) measured 3 agents x 5
rounds at roughly **101x** the token cost of a single agent, and 4 x 5 rounds on GSM8K at ~90x.
Since voting captures most of the benefit at linear cost (§3.8), **gate debate behind a cost
threshold** and default to self-consistency. Where debate is warranted, use group-local debate
with cross-group summaries (reported to cut tokens up to 46.9%) and adaptive stopping.

### 4.6 Routing, caching, batching

`ModelGateway` should implement:
- **Tier cascades** — try S/M first, escalate to L only on low confidence or failure (the tier
  abstraction already exists; make escalation a cost decision).
- **Semantic + prompt caching**, with cached calls costing ~0 but still written to the ledger and
  logged as `cached=true` (§3.3).
- **Batch** all non-interactive work.

Combined, these are reported to cut production LLM costs 50–80% without quality loss. Independent
2026 benchmarking underlines the variance available: on the same coding task, one agent used
33,000 tokens where another used 188,000 — a ~5.7x spread for the same outcome, which is why
cost-per-outcome (§4.2), not cost-per-token, is the metric to optimize.

### 4.7 Provider quota management

Fallback chains (ADR 0003) assume spare capacity exists. Add per-provider quota tracking so a
failover lands on a provider that can actually serve it, and so a quota exhaustion degrades
gracefully rather than cascading (ASI08).

---

## 5. Governance and Temporal reality

### 5.1 Long-running workflows and the event-history limit

`OperateWorkflow` and `ImproveWorkflow` are described as long-running/perpetual. Temporal
workflows accumulate event history and fail at the **51,200-event limit**. A perpetual workflow
will breach it. **Recommendation — use `Continue-As-New`**, driven by the SDK's built-in
suggestion (`workflowInfo().continueAsNewSuggested` in TypeScript) rather than a fixed iteration
count, continuing roughly every 100–1000 iterations. Respect the documented pitfalls:
- **Drain pending signals before continuing** — signals received but unprocessed are lost.
- Set **`ParentClosePolicy = ABANDON`** for child workflows that must outlive the parent.
- **Never call `continueAsNew` from a signal handler** — set a flag in the handler and continue
  from the main loop.
- Pass **minimal state** (arguments are serialized into the first event of the new execution).
- Version state arguments so in-flight executions don't continue into incompatible code.

For fixed schedules, prefer Temporal Schedules over a perpetual workflow.

### 5.2 CQRS / source-of-truth ambiguity

The design has both a normalized schema and an append-only, hash-chained event log, but never
declares which is truth. **Recommendation:** declare it explicitly — event log as write truth,
tables as query projections (CQRS), or the inverse — and specify how the hash chain is serialized
so a single canonical chain is produced under concurrent writers. Without this, "tamper-evident"
is a claim that cannot be verified.

### 5.3 Tenancy and blast radius

One Postgres holds all products *and* builder metadata, separated only by `product_id` columns. A
query bug or a compromised agent in one product's context reaches every product. **Recommendation:**
row-level security or per-product schemas; per-product secret scopes; and a hard split between
*builder* metadata and *generated-product* data. This also bounds the damage of any §2 failure.

### 5.4 Builder platform versus generated-product runtime

The design conflates the builder's infrastructure with each product's infrastructure. Generated
products each need auth, billing, tenancy, and observability — currently regenerated per product,
which multiplies both cost and risk. **Recommendation:** separate the two explicitly and give
products a **hardened golden-path template** (secure-by-default auth, billing, tenancy,
observability) reused across products rather than reinvented each time. This mirrors the "one repo
per product" isolation (ADR 0006) while recovering shared-code leverage.

### 5.5 Approval fatigue and graded circuit breakers

More human gates is not more safety once fatigue sets in: humans rubber-stamp, and the control
that owns irreversible actions degrades silently. The design tracks override rate (good) — connect
it. **Recommendation:**
- **Risk-tiered gates** — only irreversible/sensitive/costly actions block on a human.
- **Batch approvals** and "approve-similar" policies with delegated budgets, so routine work does
  not generate a gate each time.
- **Graded circuit breakers** (pause-spend / pause-deploy / human-only) instead of a single binary
  kill switch, so the system can self-throttle without a full stop.
- **Feed human overrides back** as eval and learning signal (§3.5) — an override is a labeled
  example that the agent was wrong.

### 5.6 Idempotency contract

"Idempotent, resumable" is asserted but unspecified. Define **idempotency keys at the tool-registry
boundary**, especially for deploy, payment, and git side effects, so a retried activity cannot
double-charge, double-deploy, or double-commit.

### 5.7 Memory lifecycle

Memory is currently write-only in the design — no decay, dedup, conflict resolution, or write
policy, and no defense against poisoning (§2.7). Add a lifecycle: **write policy → consolidation →
TTL/decay → provenance → validation before procedural promotion.** Never let a product's own
generated content become the builder's operating instructions without validation.

### 5.8 Attribution and causal inference

The "Outcomes → Problems" loop assumes a metric change can be attributed to a change the system
made. That is a causal-inference problem the design treats as given. Without holdouts, **CUPED**
variance reduction (which cuts experiment duration 20–50% by using pre-experiment covariates), and
sequential-testing discipline (peeking inflates false positives), the improvement loop will learn
noise and reprioritize on it. Expensive, in the same way shipping a wrong concept is.

### 5.9 Observability at scale

One full trace per workflow → stage → agent → tool → model is expensive at portfolio scale.
Add **tail-based sampling** (always keep errors), **deploy markers** in traces so incident
correlation (§7.8) is mechanical rather than inferred, cost attribution inside traces, and
**SLOs for the builder itself** — not only for the products it ships.

---

## 6. Concrete change list

### 6.1 New ADRs

Following the existing `docs/adr/NNNN-*.md` format:

| ADR | Decision |
|---|---|
| `0008-information-flow-and-taint-control.md` | Rule of Two trust-plane split; dual-LLM/quarantined context; provenance/trust labels on all artifacts; egress allowlisting for all agent traffic |
| `0009-agent-evaluation-harness.md` | Golden sets; 100% deterministic checks + 5–10% sampled LLM judge; Cohen's-kappa calibration; critic model diversity; adjudication protocol |
| `0010-cost-governor-and-circuit-breakers.md` | Two-phase budget enforcement (reserve/reconcile); cost-per-viable-concept; budget-by-phase; risk-tiered review; tier cascades |
| `0011-event-log-as-source-of-truth.md` | CQRS declaration and hash-chain serialization under concurrency |
| `0012-product-tenancy-isolation.md` | RLS/per-schema isolation; builder-vs-product split; golden-path product template |

### 6.2 Edits to existing documents (follow-ups, not applied here)

| File | Change |
|---|---|
| `docs/AGENTS.md` | Add Rule of Two to §6 Independence rules; add trust/provenance and prompt/model version to the capability contract (§3); add the adjudication protocol to §5; state that child tool scope is the intersection with the parent's, never the union |
| `docs/POLICY-AND-GOVERNANCE.md` | New "Trust & provenance" section; LITL-safe approval rendering (exact operations, not summaries); graded circuit breakers; egress policy for the agent runtime (not just sandboxes); tool-metadata pinning |
| `docs/ARCHITECTURE.md` | Prompt/model versioning; agent eval harness; cost governor; `Continue-As-New` for long-running workflows; builder-vs-generated-product split; trust-plane diagram reference |
| `docs/DATA-MODEL.md` | Trust/provenance fields; `prompt_version` and `model_version`; eval tables; budget breaker state; memory lifecycle fields (see §7) |
| `docs/ROADMAP.md` | New eval-harness stage in Phase 0 (before agents run); new red-team/injection-suite stage in Phase 6; budget-by-phase in Phase 2; `Continue-As-New` stage in Phase 7 |
| `docs/ARCHITECTURE-DIAGRAMS.md` | Add a trust-boundary diagram (untrusted vs privileged plane) and a budget-circuit-breaker flow |
| `README.md` | Add this document to the index |

---

## 7. Proposed data-model additions

| Entity | Change |
|---|---|
| `artifact` | add `trust_label` (trusted/untrusted), `provenance_ref`, `prompt_version_id` |
| `prompt_version` (new) | `id · prompt_hash · template_ref · model_tier · created_at` |
| `provenance` (new) | `id · artifact_id · source_kind · source_url · ingested_at · taint` |
| `eval_case` (new) | `id · agent · input_ref · expected_ref · rubric_ref` |
| `eval_run` (new) | `id · eval_case_id · judge_model · score · kappa_ref · at` |
| `agent_invocation` | add `prompt_version_id`, `model_version`, `temperature`, `seed` |
| `model_call` | add `model_version`; repurpose `cached` as a determinism + cost signal (§3.3) |
| `budget` | add `token_limit`, `step_limit`, `breaker_state` |
| `budget_entry` | add `phase` |
| `memory` | add `provenance_ref`, `trust_label`, `ttl_at`, `consolidated_from uuid[]` |
| `tool_registry_entry` (new) | `id · name · description_hash · approved_at · approved_by` (rug-pull defense) |

---

## 8. Verification

- **Renders clean:** valid Markdown; tables and any Mermaid intact; every relative link to existing
  docs resolves.
- **Sourced:** every quantitative claim traces to a §9 source; no unsourced numbers.
- **Mapped:** security findings map 1:1 to OWASP ASI items in §2.13.
- **Architectural, not advisory:** §2 must *close* the RCE/exfiltration path via capability
  scoping, egress allowlisting, and provenance — not merely recommend prompt-level guardrails. If a
  reader could bypass a §2 control by "convincing" a model, it is not a control.
- **Non-destructive:** this pass creates exactly one file; `git status` shows no modified source
  docs.

---

## 9. Sources

- Temporal — [Continue-As-New pattern](https://docs.temporal.io/design-patterns/continue-as-new) (51,200-event limit; pitfalls; best practices).
- Indirect prompt injection state of the art (2026): [Zylos Research](https://zylos.ai/research/2026-04-12-indirect-prompt-injection-defenses-agents-untrusted-content/) — CaMeL, FIDES, MELON, LlamaFirewall, Spotlighting, Rule of Two, AgentDojo numbers, EchoLeak (CVE-2025-32711), Unit 42, MINJA, MemoryGraft.
- [CaMeL: Defeating Prompt Injections by Design](https://arxiv.org/abs/2503.18813) — Google DeepMind, 2025.
- [FIDES: Securing AI Agents with Information-Flow Control](https://arxiv.org/abs/2505.23643) — Microsoft Research, 2025.
- [MELON: provable defense against indirect prompt injection](https://arxiv.org/abs/2502.05174) — ICML 2025.
- [OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/) and [OWASP GenAI LLM Top 10 2026](https://genai.owasp.org/resource/owasp-genai-llm-top-10-2026/) (prompt injection #1; excessive agency moved LLM06 → LLM03).
- LLM-as-a-judge in production: [2026 evaluation playbook](https://whysogeek.com/llm-as-a-judge-evals-production-2026/) (Cohen's kappa ~85%; 5–10% sampling; five judge biases; G-Eval ρ 0.51 → 0.66).
- [Multi-agent debate vs self-consistency](https://multiagentdebates.com/research/multi-agent-debate-vs-self-consistency) — "Debate or Vote" (Choi et al., NeurIPS 2025), GroupDebate (AAMAS 2026, ~101x tokens), "Talk Isn't Always Cheap" (Wynn et al., ICML MAS 2025), Du et al. (ICML 2024).
- Token-budget circuit breakers: [Context Wire](https://ctxwire.com/articles/token-budgets-circuit-breakers-agents/) and [AgentBudget whitepaper](https://agentbudget.dev/agentbudget_whitepaper_v1.pdf) (two-phase enforcement; loop detection).
- [LLM cost optimization 2026](https://nkktech.com/blog/llm-cost-optimization-strategies) (routing/caching/batching 50–80%); [agent token cost economics 2026](https://agentmarketcap.ai/blog/2026/04/23/agent-token-cost-economics-2026) (>85% of AI budget; 33k vs 188k token spread).
- [CUPED variance reduction in A/B testing](https://abtesting.cc/blog/cuped-variance-reduction/) (20–50% duration reduction; sequential-testing discipline).
