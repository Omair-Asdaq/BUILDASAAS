export class GatewayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GatewayError';
  }
}

/** Raised when a provider call fails. Never carries credentials. */
export class ProviderError extends GatewayError {
  constructor(
    public readonly provider: string,
    public readonly status: number,
    message: string,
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
