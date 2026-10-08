import type { ProviderId } from './types.js';

export interface ModelPrice {
  provider: ProviderId;
  model: string;
  /** USD per 1,000,000 input tokens. */
  inputPerMillion: number;
  /** USD per 1,000,000 output tokens. */
  outputPerMillion: number;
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
): number {
  const price = pricing.find((entry) => entry.provider === provider && entry.model === model);
  if (price === undefined) {
    return 0;
  }
  return (tokensIn / 1_000_000) * price.inputPerMillion + (tokensOut / 1_000_000) * price.outputPerMillion;
}
