import { isKnownCurrency } from '../currency.js';
import { parseDate } from '../dates.js';
import type { IsoDate } from '../dates.js';
import { LedgerError, ensure } from '../errors.js';

/** A rate is kept as an integer number of millionths: `'1.084500'` is `1_084_500n`. */
export const RATE_SCALE = 1_000_000n;

export interface Rate {
  readonly base: string;
  readonly quote: string;
  readonly date: IsoDate;
  /** Units of `quote` that one unit of `base` buys, in millionths. */
  readonly micros: bigint;
  readonly text: string;
}

/** The rate that applies on a day: which one it was, and whether it was read the other way round. */
export interface AppliedRate {
  readonly micros: bigint;
  readonly date: IsoDate;
  readonly inverted: boolean;
}

/** `'1.0845'` → `1_084_500n`. At most 6 decimals, and never zero or negative. */
export function parseRate(text: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (match === null) {
    throw new LedgerError('invalid_rate', `'${text}' is not a rate with at most 6 decimals`);
  }
  const [, whole = '0', fraction = ''] = match;
  const micros = BigInt(whole) * RATE_SCALE + BigInt(fraction.padEnd(6, '0') || '0');
  ensure(micros > 0n, 'invalid_rate', `a rate must be positive (got '${text}')`);
  return micros;
}

/** `1_084_500n` → `'1.084500'`. */
export function formatRate(micros: bigint): string {
  const whole = micros / RATE_SCALE;
  const fraction = (micros % RATE_SCALE).toString().padStart(6, '0');
  return `${whole.toString()}.${fraction}`;
}

/** 1 / rate, in millionths, rounded half to even. */
export function invertRate(micros: bigint): bigint {
  const numerator = RATE_SCALE * RATE_SCALE;
  const quotient = numerator / micros;
  const remainder = numerator % micros;
  const twice = remainder * 2n;
  if (twice > micros || (twice === micros && quotient % 2n === 1n)) {
    return quotient + 1n;
  }
  return quotient;
}

function key(base: string, quote: string): string {
  return `${base}/${quote}`;
}

/**
 * The exchange rates the ledger knows, per currency pair and day. A rate set for a pair answers for that
 * day and every later day until a newer one is set; it never answers for a day before its own date.
 */
export class RateTable {
  private readonly rates = new Map<string, Rate[]>();

  set(base: string, quote: string, date: IsoDate, text: string): Rate {
    ensure(isKnownCurrency(base), 'unknown_currency', `unknown currency '${base}'`);
    ensure(isKnownCurrency(quote), 'unknown_currency', `unknown currency '${quote}'`);
    ensure(base !== quote, 'invalid_rate', `a rate needs two different currencies (got ${base}/${quote})`);
    const rate: Rate = { base, quote, date: parseDate(date), micros: parseRate(text), text: text.trim() };
    const list = this.rates.get(key(base, quote)) ?? [];
    const kept = list.filter((existing) => existing.date !== rate.date);
    kept.push(rate);
    kept.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    this.rates.set(key(base, quote), kept);
    return rate;
  }

  /** The pair's rates in date order. */
  list(base: string, quote: string): Rate[] {
    return [...(this.rates.get(key(base, quote)) ?? [])];
  }

  private latest(base: string, quote: string, date: IsoDate): Rate | undefined {
    let found: Rate | undefined;
    for (const rate of this.rates.get(key(base, quote)) ?? []) {
      if (rate.date <= date) {
        found = rate;
      }
    }
    return found;
  }

  /**
   * The rate from `base` to `quote` that applies on `date`: the latest one dated on or before it, read
   * directly or, when only the opposite pair is known, inverted. When both directions have a rate, the more
   * recent one wins, and on the same day the direct one does. `undefined` when none applies.
   */
  find(base: string, quote: string, date: IsoDate): AppliedRate | undefined {
    parseDate(date);
    if (base === quote) {
      return { micros: RATE_SCALE, date, inverted: false };
    }
    const direct = this.latest(base, quote, date);
    const reverse = this.latest(quote, base, date);
    if (direct !== undefined && (reverse === undefined || direct.date >= reverse.date)) {
      return { micros: direct.micros, date: direct.date, inverted: false };
    }
    if (reverse !== undefined) {
      return { micros: invertRate(reverse.micros), date: reverse.date, inverted: true };
    }
    return undefined;
  }

  /** As `find`, but a missing rate is refused with `missing_rate`. */
  require(base: string, quote: string, date: IsoDate): AppliedRate {
    const rate = this.find(base, quote, date);
    if (rate === undefined) {
      throw new LedgerError('missing_rate', `no ${base}/${quote} rate on or before ${date}`);
    }
    return rate;
  }
}
