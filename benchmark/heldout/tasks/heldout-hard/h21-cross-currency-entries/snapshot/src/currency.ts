import { LedgerError } from './errors.js';

export interface Currency {
  code: string;
  name: string;
  /** Written before the amount. */
  symbol: string;
}

/** Every currency the ledger knows. Each has two decimals. */
export const CURRENCIES: readonly Currency[] = [
  { code: 'USD', name: 'US dollar', symbol: '$' },
  { code: 'EUR', name: 'Euro', symbol: '€' },
  { code: 'GBP', name: 'Pound sterling', symbol: '£' },
  { code: 'CHF', name: 'Swiss franc', symbol: 'CHF ' },
];

export function isCurrency(code: string): boolean {
  return CURRENCIES.some((entry) => entry.code === code);
}

export function assertCurrency(code: string): void {
  if (!isCurrency(code)) {
    throw new LedgerError('unknown_currency', `unknown currency: ${code}`);
  }
}

export function currency(code: string): Currency {
  const found = CURRENCIES.find((entry) => entry.code === code);
  if (found === undefined) {
    throw new LedgerError('unknown_currency', `unknown currency: ${code}`);
  }
  return found;
}
