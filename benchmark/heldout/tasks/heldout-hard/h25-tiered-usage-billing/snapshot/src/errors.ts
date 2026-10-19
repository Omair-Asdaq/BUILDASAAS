/** Every refusal in billing: a stable `code` callers branch on, and a message for people. */
export type BillingErrorCode = 'invalid_input' | 'invalid_state' | 'not_found' | 'duplicate';

export class BillingError extends Error {
  readonly code: BillingErrorCode;

  constructor(code: BillingErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'BillingError';
  }
}
