import { assertCurrency } from './currency.js';
import { LedgerError } from './errors.js';

export type AccountKind = 'asset' | 'liability' | 'equity' | 'income' | 'expense';

export const ACCOUNT_KINDS: readonly AccountKind[] = [
  'asset',
  'liability',
  'equity',
  'income',
  'expense',
];

export interface Account {
  code: string;
  name: string;
  kind: AccountKind;
  /** The currency the account is kept in. Every line on it is in this currency. */
  currency: string;
}

const CODE = /^[a-z][a-z0-9-]{1,39}$/;

/** Assets and expenses grow on the debit side; the other kinds on the credit side. */
export function debitNormal(kind: AccountKind): boolean {
  return kind === 'asset' || kind === 'expense';
}

export class Chart {
  private readonly accounts = new Map<string, Account>();

  open(account: Account): Account {
    if (!CODE.test(account.code)) {
      throw new LedgerError(
        'invalid_account',
        `an account code is lower-case letters, digits and dashes: ${account.code}`,
      );
    }
    if (!ACCOUNT_KINDS.includes(account.kind)) {
      throw new LedgerError('invalid_account', `unknown account kind: ${String(account.kind)}`);
    }
    if (account.name.trim() === '') {
      throw new LedgerError('invalid_account', 'an account needs a name');
    }
    assertCurrency(account.currency);
    if (this.accounts.has(account.code)) {
      throw new LedgerError('duplicate_account', `account ${account.code} is already open`);
    }
    const opened: Account = { ...account, name: account.name.trim() };
    this.accounts.set(opened.code, opened);
    return opened;
  }

  get(code: string): Account {
    const account = this.accounts.get(code);
    if (account === undefined) {
      throw new LedgerError('unknown_account', `unknown account: ${code}`);
    }
    return account;
  }

  has(code: string): boolean {
    return this.accounts.has(code);
  }

  /** Every account, by code. */
  all(): Account[] {
    return [...this.accounts.values()].sort((a, b) =>
      a.code < b.code ? -1 : a.code > b.code ? 1 : 0,
    );
  }
}
