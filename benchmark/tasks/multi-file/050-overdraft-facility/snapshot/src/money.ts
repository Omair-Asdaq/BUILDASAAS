import { LedgerError } from './errors.js';

const CURRENCY = /^[A-Z]{3}$/;

/** A payment amount: a whole number of minor units, at least 1. */
export function assertAmount(amount: number): number {
  if (!Number.isSafeInteger(amount) || amount < 1) {
    throw new LedgerError('invalid_amount', `an amount is a whole number of minor units of at least 1, got ${String(amount)}`);
  }
  return amount;
}

export function assertCurrency(currency: string): string {
  if (!CURRENCY.test(currency)) {
    throw new LedgerError('invalid_currency', `a currency is a three-letter ISO code, got '${currency}'`);
  }
  return currency;
}

/** `-1234.50`: every currency here has two decimals. */
export function formatMinor(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  const magnitude = Math.abs(amount);
  return `${sign}${String(Math.floor(magnitude / 100))}.${String(magnitude % 100).padStart(2, '0')}`;
}
