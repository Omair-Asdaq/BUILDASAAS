import { LedgerError } from './errors.js';

/** The currencies the ledger knows, with the number of digits of their minor unit. */
const MINOR_DIGITS: Readonly<Record<string, number>> = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  CHF: 2,
  JPY: 0,
  KWD: 3,
};

export function isKnownCurrency(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(MINOR_DIGITS, code);
}

/** The digits of `code`'s minor unit; an unknown currency is refused. */
export function minorDigits(code: string): number {
  const digits = MINOR_DIGITS[code];
  if (digits === undefined) {
    throw new LedgerError('unknown_currency', `unknown currency '${code}'`);
  }
  return digits;
}

/** How many minor units make one major unit of `code` (100 for USD, 1 for JPY, 1000 for KWD). */
export function minorPerMajor(code: string): number {
  return 10 ** minorDigits(code);
}

export function knownCurrencies(): string[] {
  return Object.keys(MINOR_DIGITS).sort();
}
