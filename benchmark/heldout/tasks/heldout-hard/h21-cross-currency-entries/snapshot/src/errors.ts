/** Every refusal in the ledger: a stable `code` callers branch on, and a message for people. */
export type LedgerErrorCode =
  | 'invalid_amount'
  | 'invalid_day'
  | 'invalid_account'
  | 'invalid_entry'
  | 'invalid_rate'
  | 'invalid_record'
  | 'unknown_currency'
  | 'unknown_account'
  | 'duplicate_account'
  | 'currency_mismatch'
  | 'unbalanced'
  | 'no_rate';

export class LedgerError extends Error {
  readonly code: LedgerErrorCode;

  constructor(code: LedgerErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'LedgerError';
  }
}
