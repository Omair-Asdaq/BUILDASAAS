import { BillingError } from './errors.js';

/** An amount in minor units (cents) of one currency. Amounts are integers; nothing here is a float. */
export interface Money {
  readonly amountMinor: number;
  readonly currency: string;
}

const CURRENCY = /^[A-Z]{3}$/;

export function money(amountMinor: number, currency: string): Money {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new BillingError('invalid_amount', `an amount is a whole number of minor units, got ${String(amountMinor)}`);
  }
  if (!CURRENCY.test(currency)) {
    throw new BillingError('invalid_currency', `a currency is a three-letter ISO code, got '${currency}'`);
  }
  return { amountMinor: amountMinor === 0 ? 0 : amountMinor, currency };
}

export function zero(currency: string): Money {
  return money(0, currency);
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new BillingError('currency_mismatch', `cannot combine ${a.currency} with ${b.currency}`);
  }
}

export function add(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor + b.amountMinor, a.currency);
}

export function subtract(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor - b.amountMinor, a.currency);
}

export function negate(amount: Money): Money {
  return money(-amount.amountMinor, amount.currency);
}

export function sum(amounts: readonly Money[], currency: string): Money {
  return amounts.reduce((total, amount) => add(total, amount), zero(currency));
}

/** Negative, zero or positive as `a` is less than, equal to or greater than `b`. */
export function compare(a: Money, b: Money): number {
  assertSameCurrency(a, b);
  return Math.sign(a.amountMinor - b.amountMinor);
}

/**
 * `amount × numerator ÷ denominator`, rounded to a whole minor unit half away from zero: half a cent
 * becomes a cent, and minus half a cent becomes minus a cent. Integer arithmetic only.
 */
export function scale(amount: Money, numerator: number, denominator: number): Money {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || numerator < 0 || denominator <= 0) {
    throw new BillingError('invalid_amount', `cannot scale by ${String(numerator)}/${String(denominator)}`);
  }
  const magnitude = Math.abs(amount.amountMinor) * numerator;
  const rounded = Math.floor((2 * magnitude + denominator) / (2 * denominator));
  return money(amount.amountMinor < 0 ? -rounded : rounded, amount.currency);
}

/** `1234.56 USD`, `-0.05 EUR`: every currency here has two decimals. */
export function format(amount: Money): string {
  const sign = amount.amountMinor < 0 ? '-' : '';
  const magnitude = Math.abs(amount.amountMinor);
  const major = Math.floor(magnitude / 100);
  const minor = String(magnitude % 100).padStart(2, '0');
  return `${sign}${String(major)}.${minor} ${amount.currency}`;
}
