export type BillingErrorCode =
  | 'invalid_amount'
  | 'invalid_currency'
  | 'currency_mismatch'
  | 'invalid_day'
  | 'invalid_customer'
  | 'unknown_plan'
  | 'unknown_subscription'
  | 'subscription_canceled'
  | 'same_plan'
  | 'interval_mismatch'
  | 'outside_period';

/** Every refusal the library makes carries a stable code; callers branch on the code, never the message. */
export class BillingError extends Error {
  readonly code: BillingErrorCode;

  constructor(code: BillingErrorCode, message: string) {
    super(message);
    this.name = 'BillingError';
    this.code = code;
  }
}
