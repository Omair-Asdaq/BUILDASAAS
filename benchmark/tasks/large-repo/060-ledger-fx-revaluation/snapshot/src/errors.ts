/** Every way the ledger refuses a request. The code is the stable part; the message is for people. */
export type LedgerErrorCode =
  | 'unknown_currency'
  | 'currency_mismatch'
  | 'invalid_amount'
  | 'invalid_date'
  | 'invalid_rate'
  | 'missing_rate'
  | 'unknown_entity'
  | 'duplicate_entity'
  | 'unknown_account'
  | 'duplicate_account'
  | 'invalid_account'
  | 'account_closed'
  | 'account_not_empty'
  | 'empty_entry'
  | 'unbalanced_entry'
  | 'invalid_line'
  | 'unknown_entry'
  | 'already_reversed'
  | 'duplicate_reference'
  | 'unknown_period'
  | 'invalid_period'
  | 'period_not_open'
  | 'period_closed'
  | 'period_locked'
  | 'period_already_open'
  | 'earlier_period_open'
  | 'later_period_closed'
  | 'trial_balance_unbalanced'
  | 'invalid_csv'
  | 'invalid_statement'
  | 'not_reconcilable';

export class LedgerError extends Error {
  readonly code: LedgerErrorCode;

  constructor(code: LedgerErrorCode, message: string) {
    super(message);
    this.name = 'LedgerError';
    this.code = code;
  }
}

/** Throws a `LedgerError` when `condition` is false. */
export function ensure(condition: boolean, code: LedgerErrorCode, message: string): asserts condition {
  if (!condition) {
    throw new LedgerError(code, message);
  }
}
