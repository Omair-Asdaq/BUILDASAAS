export type LedgerErrorCode =
  | 'invalid_amount'
  | 'invalid_currency'
  | 'unknown_account'
  | 'account_frozen'
  | 'account_closed'
  | 'already_frozen'
  | 'not_frozen'
  | 'insufficient_funds'
  | 'limit_below_balance'
  | 'currency_mismatch'
  | 'same_account'
  | 'balance_not_zero'
  | 'concurrent_change';

/** Every refusal carries a stable code; callers branch on the code, never on the message. */
export class LedgerError extends Error {
  readonly code: LedgerErrorCode;

  constructor(code: LedgerErrorCode, message: string) {
    super(message);
    this.name = 'LedgerError';
    this.code = code;
  }
}
