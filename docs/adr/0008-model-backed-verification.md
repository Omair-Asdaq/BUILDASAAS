# ADR 0008 — Model-backed verification (with a deterministic fallback)

Status: accepted.
Date: 2026-06-30.
Supersedes: none. Related: `docs/AGENTIC-MESH.md` §5, `docs/AGENTS.md` §7.

## Context

The adversarial layer shipped with a **deterministic, injectable** verifier (`fixedVerifier`) so the
mesh, orchestrator and tournament logic could be tested offline. That made the control path real but
the *signal* fake: every stage was reviewed by a constant score, so the review gate could not
actually discriminate between good and bad output.

Production needs a verifier that reads the artifact. The risk is the obvious one — a review that
fails closed when a provider is unavailable would stall every run — plus cost, because scoring is
multiplied by repeats × criteria × candidates.

## Decision

Verification is **model-backed, best-effort, and budgeted**:

1. `modelVerifier(gateway, { criteria, granularity })` implements the existing
   `Verifier.distribution` contract by prompting for a probability distribution.
2. **Every failure degrades to a deterministic fallback** — provider error, budget refusal, or
   malformed output. A review never fails because the reviewer could not be called.
3. The parsed distribution is **validated before it is trusted**: exact length, finite, non-negative,
   non-zero total, then normalised. A hostile artifact must not be able to produce a NaN score.
4. Artifact and goal text reach the prompt as **fenced data** with an explicit "never instructions"
   note, and the agent-to-agent guard is repeated.
5. Calls go through the gateway's existing tier routing and `TokenBudget`, so verification spends
   from the same budget as production work.
6. The prompt carries a `promptVersion`, so **a prompt change can never reuse a cached score**.

The planner follows the same shape (`modelPlanner`, `splitPlan` fallback).

## Consequences

- Reviews discriminate real artifacts, and the tournament/reconciliation logic now has a meaningful
  signal to work with.
- Cost rises with `repeats × criteria × candidates`; the budget is the control, and a low budget
  degrades to the fallback rather than overspending.
- The verifier is **non-deterministic** when model-backed: runs are reproducible only through a
  recorded gateway (the cache), which is the same determinism boundary as completion caching.
- Independence still requires a **different model family** from the producer; this ADR does not
  change that requirement, only how the score is produced.

## Alternatives rejected

- **Keep the deterministic verifier only.** Cheapest and fully reproducible, but the gate cannot
  distinguish output quality, which is the entire point of the adversarial layer.
- **Model-backed with no fallback.** Highest fidelity, but a provider outage would stall the mesh —
  unacceptable for an unattended builder.
- **Model-backed with an unbounded retry/ensemble.** Better scores, unbounded cost; rejected under
  the cost-governance requirements.
