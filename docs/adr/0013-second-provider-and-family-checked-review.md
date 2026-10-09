# ADR 0013 — A second provider, family-checked review, and route-scoped caches

Status: accepted.
Date: 2026-10-09.
Related: `docs/AGENTS.md` §7–§8, `docs/AGENTIC-MESH.md`, `docs/CACHING.md`, `docs/adr/0003-byok-multi-provider-model-gateway.md`, `docs/adr/0012-agent-path.md`.

## Context

"An independent reviewer" was, until now, an assertion the caller could make. Three gaps made it so:

- **The second provider was unreachable.** The Anthropic adapter existed, but `MODEL_PROVIDER` accepted
  only `openai`, so there was no configuration in which a reviewer ran on a different model.
- **Family was a free-form label.** `AgentCard.modelFamily` was read as an inequality filter in
  `reviewersFor`, never validated, and nothing recorded when the filter emptied the candidate set — the
  orchestrator simply threw and the run stopped.
- **The semantic cache was not route-scoped.** The completion cache had been scoped to the answering
  route; the prompt-similarity cache still keyed on the request shape alone, so two routes could share a
  near-duplicate completion.

A fourth gap followed from the first: with two providers there are two bills, and the token budget
bounds volume, not money.

## Decision

**The route is part of every cache key, the family is declared configuration, and an independent
review is enforced rather than assumed.**

- **`REVIEW_MODEL_*` is accepted as a group.** `REVIEW_MODEL_API_KEY`, `REVIEW_MODEL_BASE_URL` and
  `REVIEW_MODEL_NAME` (with an optional `REVIEW_MODEL_PROVIDER`, default `openai`) are set together or
  not at all; a partial group is **refused at boot**, not silently ignored. The key is never included in
  an error and matches the telemetry scrubber's sensitive-key pattern (`api[-_]?key`), so it cannot be
  logged. `MODEL_PROVIDER` now accepts `anthropic` as well as `openai`, so the second provider is a
  configuration change, not a code change.
- **Family is declared, never inferred.** It is not derived from the provider, the base URL or the
  model name: those are labels, not lineage, and inferring independence from a label is how two
  instances of one model pass as an independent pair. `AgentMesh.register` refuses a card with no
  declared family, so "unknown" cannot read as "different".
- **The mesh decides the reviewer, and says whether it is independent.**
  `AgentMesh.reviewCandidateFor(producerId)` prefers an independent reviewer (a different declared
  family); when none exists it returns the best *allowed* reviewer marked `independent: false`. The
  orchestrator then **refuses** the review — `accepted: false`, never a pass — and records
  `same-family, not independent` in the stage outcome and in memory. "No second family" is therefore
  visible and cannot be mistaken for a passed review.
- **The semantic cache is scoped to the answering route.** `SemanticCache.lookup`/`insert` take the
  `RouteTarget`, and the entry's namespace includes `provider` and `model`, matching the exact cache.
- **Cost is capped per provider.** `ProviderCostCaps` keeps a USD ceiling per provider, reserved as an
  upper bound before the call and reconciled with the actual cost after. The bound is computed from the
  provider's **own pricing entries** — the model's entry when it exists, the provider's highest known
  rate otherwise, so an unknown model cannot pass at a computed cost of zero. A configured cap refuses a
  provider with no pricing at all rather than calling it unpriced. (Superseded in Phase L1: the cap is
  keyed **per route** — `provider|model` — so two models behind one provider keep separate ceilings;
  see `docs/adr/0014-real-provider-gateway.md`.)

## Consequences

- A run whose only allowed reviewer shares the producer's family now completes with a refused review
  instead of throwing. The gate still blocks it (`accepted: false`), but the failure is now a recorded
  fact rather than an exception, and the run's other stages can still be reported.
- Two providers means two adapters, two pricing entries and two cap accounts. A provider whose cost
  cannot be bounded is refused when a cap is configured; without a cap, behaviour is unchanged.
- The semantic cache's hit rate may drop: a near-duplicate prompt answered by a different route is now a
  miss. That is the intended trade — correctness over reuse across families.

## Residual risk (stated everywhere, proven nowhere)

**Nothing in this repository can verify which model actually answered.** The provider and model recorded
on a result are the ones the gateway *asked*, and the boundary that would confirm them is the provider's
own response, which this code does not authenticate. Independence is therefore enforced over *declared*
configuration: a deployment that declares two families but points both at one model gets the shape of
independence and not the substance. Every cache, cost and review guarantee here inherits that limit.

## Alternatives rejected

- **Infer the family from the provider or the model name.** Two instances of one model behind different
  names would pass as an independent pair — exactly the failure the check exists to prevent.
- **Throw when no independent reviewer exists.** The run stopped with no record of *why*; a refused and
  recorded review is the same outcome with the reason attached, and it does not collapse "no reviewer
  reached the work" into "the work failed".
- **One global cost ceiling.** With two providers it lets one provider consume the other's headroom, and
  it cannot be computed from a single provider's pricing entries.
- **Leave the semantic cache request-scoped.** A near-duplicate prompt is not a near-duplicate answer
  across models; reuse across routes is the cross-family leak this phase closes.
