export class GatewayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GatewayError';
  }
}

/** Token usage a provider reported for a call — including one that answered with an error. */
export interface ProviderUsage {
  tokensIn: number;
  /**
   * Output tokens charged for the call, **including** the provider-reported reasoning tokens: they are
   * billed at the output rate and are absent from the wire's `completion_tokens`, so a budget that
   * ignored them would under-count every reasoning call.
   */
  tokensOut: number;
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
