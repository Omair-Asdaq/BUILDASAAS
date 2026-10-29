import { minorDigits } from '../currency.js';
import { money } from '../money.js';
import type { Money } from '../money.js';
import { RATE_SCALE } from './rates.js';

/** `numerator / denominator`, rounded half to even. Both are integers; the denominator is positive. */
export function divideHalfEven(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  let quotient = magnitude / denominator;
  const twice = (magnitude % denominator) * 2n;
  if (twice > denominator || (twice === denominator && quotient % 2n === 1n)) {
    quotient += 1n;
  }
  return negative ? -quotient : quotient;
}

/**
 * `amount` in `to`, at a rate in millionths (units of `to` per unit of `amount.currency`), rounded to the
 * minor unit of `to`, half to even. Exact: the arithmetic is done in integers, never in floating point.
 */
export function convert(amount: Money, to: string, micros: bigint): Money {
  if (amount.currency === to) {
    return amount;
  }
  const fromDigits = minorDigits(amount.currency);
  const toDigits = minorDigits(to);
  const numerator = BigInt(amount.amount) * micros * 10n ** BigInt(toDigits);
  const denominator = RATE_SCALE * 10n ** BigInt(fromDigits);
  return money(Number(divideHalfEven(numerator, denominator)), to);
}
