# ADR 0014 — The real provider gateway: per-route cost, reasoning tokens, bounded retries, and two wired routes

Status: accepted.
Date: 2026-10-09.
Related: `docs/adr/0003-byok-multi-provider-model-gateway.md`, `docs/adr/0013-second-provider-and-family-checked-review.md`, `docs/CACHING.md` §6, `docs/AGENTS.md` §7, `docs/POLICY-AND-GOVERNANCE.md` §4, `packages/model-gateway/src/gateway.ts`.

## Context

Phase L points the benchmark at real models through the Command Code Provider API
(`https://api.commandcode.ai/provider/v1/chat/completions`, `Authorization: Bearer <key>`, the OpenAI
error envelope, `429` on rate limiting, usage returned). Reading the gateway against that contract
found four gaps between what it claimed and what it did:

- **Cost was accounted per provider, not per route.** `ProviderCostCaps` keyed its spend and
  reservations by `ProviderId`, and `readCostCaps` derived one ceiling per provider. Two models behind
  one provider therefore shared a single ceiling: a runaway on the cheap model could consume the
  expensive model's headroom, and one model's spend masked the other's.
- **Reasoning tokens were invisible.** The OpenAI adapter read `prompt_tokens` and
  `completion_tokens` only. `usage.completion_tokens_details.reasoning_tokens` — billed at the output
  rate and reported *beside* `completion_tokens` — was dropped, so the budget, the cap and the ledger
  under-counted every reasoning call.
- **There was no retry, and a failed attempt's spend was uncharged.** A `429` threw immediately. On
  failure the gateway released the cost reservation and never reconciled, so tokens a provider had
  already charged for disappeared from the ledger and the cap — a retry was, in effect, free.
  `TokenBudget` had no `release` at all, so a failed attempt's reservation was never returned.
- **The reviewer route did not exist.** The worker built one gateway routed at the coder's model and
  passed it to *both* the coder and the reviewer slots. A review call therefore reached the coder's
  model; only the declared `family` carried the independence claim, and the call could not follow it.

## Decision

**Cost is accounted per route, a call is charged for what the provider actually used, a transient
failure is retried a bounded number of times, and each role gets its own route.**

- **`ProviderCostBudget` is keyed by route (`provider|model`).** `RouteKey` is a template-literal type
  and `routeKey(provider, model)` builds it. `readCostCaps` gives each distinct route the
  `MODEL_COST_CAP_USD` ceiling. A route with no cap is unbounded — the map is the whole policy — and a
  capped route without an exact model pricing entry is refused rather than called unpriced. This
  supersedes the earlier fallback to another model's price; token and price estimates do not guarantee
  the final provider bill.
- **Reasoning tokens count as output tokens.** `usageOf` in the OpenAI adapter adds
  `completion_tokens_details.reasoning_tokens` to `tokensOut`, so the result, `computeCost`, the
  ledger and the budget all see them.
- **A bounded retry with exponential backoff, inside the cap.** `RetryPolicy { maxAttempts,
  baseDelayMs }` (default 3 attempts, 250 ms base) retries a `429` or a `5xx`; the nth retry waits
  `baseDelayMs * 2 ** (n - 1)`. Every attempt settles its **own** reservation: a success is charged at
  its real cost, and a failure that still reported usage (`ProviderError.usage`) is charged for those
  tokens and recorded in the ledger with `outcome: 'failed'` — so a retry is never free. An attempt
  that never reached the provider returns its reservation (`TokenBudget.release`,
  `ProviderCostCaps.release`). A **malformed body** (`ProviderError.malformed`) is a failed step and is
  never retried.
- **Two gateways, one per role.** `createPathGateways` builds a coder gateway and a reviewer gateway,
  each with `routes` pointing at its own `{provider, model}`; both share one `providerCaps` so a run's
  ceilings hold across roles rather than per role. The runtime's declared-family check is unchanged —
  a review call now actually reaches the reviewer's model, so the claim the check asserts is the claim
  the call follows.
- **The invariants this preserves:** *the declared family is trusted configuration, and the gateway is
  a third party between the repository and both models.*

## Consequences

- Two models behind one provider now have separate caps and separate totals; a runaway on one stops at
  its own cap and leaves the other untouched. A run whose two roles resolve to the same route is
  bounded by that one route's ceiling, because the cap instance is shared.
- A `429` costs the tokens the provider charged for it and is bounded by `maxAttempts`; a `5xx` is
  retried the same way. The default backoff is real, so a hard failure costs two extra round trips —
  bounded and visible in the ledger.
- The ledger gains `outcome`, so hit-rate statistics count succeeded calls only while spend still
  includes a failed attempt's tokens.
- The outbound guard already allows `api.commandcode.ai`: it is an `https` public host, and the
  optional `allowedHosts` list is unset by default. No allowlist entry is required; if one is ever
  configured, the host must be on it.

## Residual risk (stated everywhere, proven nowhere)

**Nothing in this repository can verify which model actually answered.** The provider and model on a
result are the ones the gateway *asked* for; the confirming boundary is the provider's own response,
which this code does not authenticate. Two routes mean two accounts here, not two vendors proven.
Pricing is supplied configuration: a wrong entry produces a wrong cap and a wrong ledger, and the code
cannot detect it. The retry policy is bounded but not adaptive — a provider that is down for longer
than the backoff still fails, by design.

## Alternatives rejected

- **One cost ceiling per provider.** Two models behind one provider share a bill in accounting but not
  in behaviour: one model's runaway consuming the other's headroom is the failure the cap exists to
  stop, and per-provider keying cannot express "this model, not that one".
- **Retry at the caller.** The caller cannot see a reservation to return or a usage block to charge, so
  a retry there is exactly the free retry this ADR closes.
- **Retry a malformed body.** A body that does not parse is not a flake; retrying it spends twice on
  the same wrong answer. It is a failed step.
- **Drop an error's usage.** A provider that answers with an error may still have charged; discarding
  that usage is what made the retry free.
- **Route the reviewer through the coder's gateway.** That is the state this ADR fixes: the review
  reaches the coder's model and the independence claim is unverifiable in practice.
