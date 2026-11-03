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
 * for real budgeting. An unknown model has an unknown cost, not a zero cost.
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
): number | null {
  const price = pricing.find((entry) => entry.provider === provider && entry.model === model);
  if (price === undefined) {
    return null;
  }
  const cached = Math.min(Math.max(cachedTokensIn, 0), tokensIn);
  return (
    ((tokensIn - cached) / 1_000_000) * price.inputPerMillion +
    (cached / 1_000_000) * (price.cachedInputPerMillion ?? price.inputPerMillion) +
    (tokensOut / 1_000_000) * price.outputPerMillion
  );
}

/** A configured model price; another model's price cannot establish a bound for this route. */
export function boundingPrice(
  pricing: readonly ModelPrice[],
  provider: ProviderId,
  model: string,
): ModelPrice | undefined {
  return pricing.find((entry) => entry.provider === provider && entry.model === model);
}

/** The cost of the supplied token estimate at the higher configured rate; actual usage may differ. */
export function upperBoundCost(price: ModelPrice, estimatedTokens: number): number {
  return (estimatedTokens / 1_000_000) * Math.max(
    price.inputPerMillion, price.outputPerMillion, price.cachedInputPerMillion ?? price.inputPerMillion,
  );
}
