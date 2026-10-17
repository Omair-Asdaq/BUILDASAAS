/** The five account types of double-entry bookkeeping. */
export type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';

export type Side = 'debit' | 'credit';

export interface Account {
  readonly entityId: string;
  /** Four digits, unique within the entity. */
  readonly code: string;
  readonly name: string;
  readonly type: AccountType;
  /** The currency the account is kept in: its lines' `amount` is in this currency. */
  readonly currency: string;
  /** A fixed number of currency units (cash, receivables, payables, loans); see the README. */
  readonly monetary: boolean;
  readonly parent: string | null;
  closed: boolean;
}

export interface AccountInput {
  code: string;
  name: string;
  type: AccountType;
  /** Defaults to the entity's functional currency. */
  currency?: string;
  /** Defaults to `true` for assets and liabilities that are not inventory or fixed assets: see `defaultMonetary`. */
  monetary?: boolean;
  parent?: string;
}

export const ACCOUNT_TYPES: readonly AccountType[] = ['asset', 'liability', 'equity', 'income', 'expense'];

/** The side that increases an account of this type. */
export function normalSide(type: AccountType): Side {
  return type === 'asset' || type === 'expense' ? 'debit' : 'credit';
}

/** Asset, liability and equity accounts appear on the balance sheet; income and expense do not. */
export function isBalanceSheet(type: AccountType): boolean {
  return type === 'asset' || type === 'liability' || type === 'equity';
}

/**
 * Whether an account is monetary when the caller does not say: liabilities are, equity, income and expense
 * are not, and assets are unless their name says inventory, stock, equipment, property or fixed asset.
 */
export function defaultMonetary(type: AccountType, name: string): boolean {
  if (type === 'liability') {
    return true;
  }
  if (type !== 'asset') {
    return false;
  }
  return !/\b(inventory|stock|equipment|property|fixed assets?|plant|vehicles?|depreciation)\b/i.test(name);
}

export function opposite(side: Side): Side {
  return side === 'debit' ? 'credit' : 'debit';
}
