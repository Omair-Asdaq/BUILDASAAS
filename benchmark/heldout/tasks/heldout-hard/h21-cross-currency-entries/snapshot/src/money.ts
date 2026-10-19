import { assertCurrency } from './currency.js';
import { LedgerError } from './errors.js';

/** An amount in integer minor units (cents) of one currency. Never a float. */
export interface Money {
  readonly currency: string;
  readonly minor: number;
}

export function money(currency: string, minor: number): Money {
  assertCurrency(currency);
  if (!Number.isSafeInteger(minor)) {
    throw new LedgerError(
      'invalid_amount',
      `an amount is a whole number of minor units, not ${String(minor)}`,
    );
  }
  // Never a negative zero: it is not equal to zero everywhere a comparison uses Object.is.
  return { currency, minor: minor === 0 ? 0 : minor };
}

export function zero(currency: string): Money {
  return money(currency, 0);
}

function sameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new LedgerError('currency_mismatch', `${a.currency} and ${b.currency} cannot be combined`);
  }
}

export function add(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(a.currency, a.minor + b.minor);
}

export function subtract(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(a.currency, a.minor - b.minor);
}

export function negate(a: Money): Money {
  return money(a.currency, -a.minor);
}

export function sum(currency: string, amounts: readonly Money[]): Money {
  return amounts.reduce((total, amount) => add(total, amount), zero(currency));
}

export function isPositive(a: Money): boolean {
  return a.minor > 0;
}

export function equals(a: Money, b: Money): boolean {
  return a.currency === b.currency && a.minor === b.minor;
}

/**
 * `minor × numerator ÷ denominator`, rounded half to even to a whole minor unit: the one rounding rule in the
 * ledger. Computed in integers, so no float is ever rounded.
 */
export function scaleHalfEven(minor: number, numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new LedgerError('invalid_amount', 'a scale is a ratio of integers with a positive denominator');
  }
  const product = BigInt(minor) * BigInt(numerator);
  const divisor = BigInt(denominator);
  const negative = product < 0n;
  const magnitude = negative ? -product : product;
  let quotient = magnitude / divisor;
  const twice = (magnitude % divisor) * 2n;
  if (twice > divisor || (twice === divisor && quotient % 2n === 1n)) {
    quotient += 1n;
  }
  const result = Number(quotient);
  return negative && result !== 0 ? -result : result;
}
