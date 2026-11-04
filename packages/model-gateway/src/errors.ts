export class GatewayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GatewayError';
  }
}

/** Remove the configured credential from untrusted provider error text before exposing it. */
export function redactProviderError(message: unknown, apiKey: string, fallback: string): string {
  let safe = typeof message === 'string' ? message : fallback;
  if (apiKey === '') return safe;
  const values = new Set([apiKey]);
  try { values.add(encodeURIComponent(apiKey)); } catch { /* A malformed Unicode key has no URL encoding. */ }
  for (const value of values) {
    safe = safe.split(value).join('[redacted]');
  }
  return safe;
}

/** Token usage a provider reported for a call — including one that answered with an error. */
export interface ProviderUsage {
  tokensIn: number;
  /**
   * Output tokens charged for the call, reasoning included. On the OpenAI wire reasoning tokens are a
   * **part** of `completion_tokens` (measured 2026-10-17: completion 683 = reasoning 606 + a 60-word
   * answer), so they are not added again — adding them billed every reasoning call's output about twice.
   */
  tokensOut: number;
  /**
   * Of `tokensIn`, the tokens the provider served from its prompt cache and bills at the cached rate
   * (OpenAI wire `prompt_tokens_details.cached_tokens`; Anthropic `cache_read_input_tokens`).
   */
  cachedTokensIn?: number;
  /**
   * The reasoning tokens the response reported *beside* `completion_tokens`, or absent when the
   * provider reported no breakdown. Only for reporting: `tokensOut` already includes them.
   */
  reasoningTokens?: number;
}

/** Raised when a provider call fails. Never carries credentials. */
export class ProviderError extends GatewayError {
  constructor(
    public readonly provider: string,
    public readonly status: number,
    message: string,
    /**
     * Usage the provider reported despite the failure, or `null` when it reported none. Charged by
     * the gateway, because an attempt that consumed tokens is not free even when it failed.
     */
    public readonly usage: ProviderUsage | null = null,
    /** The body could not be read as the expected shape: a failed step, never a retried one. */
    public readonly malformed = false,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/**
 * Raised when the durable reservation hold could not be written, so the provider was **not** called.
 *
 * It ends the whole call rather than falling through to the next provider: a fallback would reach a
 * provider with the same broken store and no durable hold at all, which is the failure the hold
 * exists to prevent. The local reservations taken before the open are released before this is raised.
 */
export class ReservationHoldError extends GatewayError {
  constructor(message: string) {
    super(message);
    this.name = 'ReservationHoldError';
  }
}

/** Raised by the budget breaker before a call that would exceed the ceiling. */
export class BudgetExceededError extends GatewayError {
  constructor(message: string) {
    super(message);
    this.name = 'BudgetExceededError';
  }
}

export interface ProviderAttempt {
  provider: string;
  reason: string;
}

export class AllProvidersFailedError extends GatewayError {
  constructor(public readonly attempts: ProviderAttempt[]) {
    super(
      `all providers failed: ${
        attempts.length === 0
          ? 'no providers configured'
          : attempts.map((attempt) => `${attempt.provider} (${attempt.reason})`).join(', ')
      }`,
    );
    this.name = 'AllProvidersFailedError';
  }
}
