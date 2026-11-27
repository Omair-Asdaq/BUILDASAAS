import type { ProviderId } from './types.js';

export interface ModelPrice {
  provider: ProviderId;
  model: string;
  /** USD per 1,000,000 input tokens. */
  inputPerMillion: number;
  /** USD per 1,000,000 output tokens. */
  outputPerMillion: number;
  /**
   * USD per 1,000,000 input tokens served from the provider's prompt cache. Absent means the input
   * rate: never cheaper than what was actually published.
   */
  cachedInputPerMillion?: number;
}

/**
 * Illustrative prices. Update from provider pricing pages before relying on the ledger
 * for real budgeting. Unknown models cost 0 (the ledger reports a 0-cost call).
 */
export const DEFAULT_PRICING: readonly ModelPrice[] = [
  { provider: 'anthropic', model: 'claude-sonnet-4-5', inputPerMillion: 3, outputPerMillion: 15 },
  { provider: 'anthropic', model: 'claude-haiku-4-5', inputPerMillion: 1, outputPerMillion: 5 },
  { provider: 'openai', model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 },
  { provider: 'openai', model: 'gpt-4.1-mini', inputPerMillion: 0.4, outputPerMillion: 1.6 },
];

export function computeCost(
  pricing: readonly ModelPrice[],
  provider: ProviderId,
  model: string,
  tokensIn: number,
  tokensOut: number,
  cachedTokensIn = 0,
): number {
  const price = pricing.find((entry) => entry.provider === provider && entry.model === model);
  if (price === undefined) {
    return 0;
  }
  const cached = Math.min(Math.max(cachedTokensIn, 0), tokensIn);
  return (
    ((tokensIn - cached) / 1_000_000) * price.inputPerMillion +
    (cached / 1_000_000) * (price.cachedInputPerMillion ?? price.inputPerMillion) +
    (tokensOut / 1_000_000) * price.outputPerMillion
  );
}

/**
 * The price that **bounds** a provider's cost when the model has no entry of its own: the provider's
 * most expensive known rate. A cost cap computed from a 0-cost unknown model would never trigger —
 * which is exactly the runaway it exists to stop — so a cap uses this instead of `computeCost`.
 * `undefined` means the provider has no pricing at all, which a configured cap refuses to guess at.
 */
export function boundingPrice(
  pricing: readonly ModelPrice[],
  provider: ProviderId,
  model: string,
): ModelPrice | undefined {
  const exact = pricing.find((entry) => entry.provider === provider && entry.model === model);
  if (exact !== undefined) {
    return exact;
  }
  const known = pricing.filter((entry) => entry.provider === provider);
  if (known.length === 0) {
    return undefined;
  }
  // Selected by the largest *single* rate, not the sum: `upperBoundCost` prices every estimated
  // token at `Math.max(input, output)`, so a bound chosen by the sum can pick a candidate whose max
  // rate is lower than another's and thus under-bound the very call this exists to cap.
  return known.reduce((max, entry) =>
    Math.max(entry.inputPerMillion, entry.outputPerMillion) > Math.max(max.inputPerMillion, max.outputPerMillion)
      ? entry
      : max,
  );
}

/**
 * The upper bound of a call's cost, in USD: every estimated token priced at the output rate.
 *
 * This is intentionally loose — it prices the *prompt* at the output rate too — and is used to bound a
 * route whose model has no price of its own (`boundingPrice` returns the provider's most expensive
 * known model, whose input rate may be far above the real one). The exact route's own bound is
 * `upperBoundCostSplit`, which prices each side at its own rate.
 */
export function upperBoundCost(price: ModelPrice, estimatedTokens: number): number {
  return (estimatedTokens / 1_000_000) * Math.max(price.inputPerMillion, price.outputPerMillion);
}

/**
 * The upper bound of a call's cost with each side priced at its own rate: the prompt at the input rate
 * and the whole output ceiling at the output rate.
 *
 * This is still an upper bound — the provider can never charge more than `promptTokens × input +
 * maxTokens × output`, since the prompt is fixed before the call and the completion cannot exceed the
 * ceiling — but it is materially **tighter** than pricing the entire estimate at the output rate, which
 * charges the prompt at the (usually higher) output rate as well.
 *
 * Measured (2026-11-27, dev run): three Python tasks whose *actual* coder-route spend was $0.066–$0.080
 * were refused for crossing the $0.115 per-route cap, because the reservation priced the whole estimate
 * — prompt plus output ceiling — at the $1.20/M output rate. The same reservation under this split bound
 * is about a third lower on the same calls (measured: $0.0334 → $0.0231 on a 11.4 K-token prompt with a
 * 16,384 ceiling). The dollar cap, the failure threshold and the ledger's accounting are unchanged; only
 * the pre-call reservation is tighter, and the post-call reconcile still books what was actually spent.
 *
 * `promptTokens` must be the estimate of the prompt only, not prompt + ceiling.
 */
export function upperBoundCostSplit(
  price: ModelPrice,
  promptTokens: number,
  maxTokens: number,
): number {
  const input = Math.max(0, promptTokens) * price.inputPerMillion;
  const output = Math.max(0, maxTokens) * price.outputPerMillion;
  return (input + output) / 1_000_000;
}
