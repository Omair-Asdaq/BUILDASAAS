import { assertDay, isOnOrBefore } from './calendar.js';
import { assertCurrency } from './currency.js';
import { LedgerError } from './errors.js';
import { money, scaleHalfEven } from './money.js';
import type { Money } from './money.js';

/** Rates are quoted in parts per million. */
export const PPM = 1_000_000;

export interface RateQuote {
  day: string;
  from: string;
  to: string;
  ppm: number;
}

function pairKey(from: string, to: string): string {
  return `${from}>${to}`;
}

/** Exchange rates by day. A rate applies from its day until the next quote for the same pair. */
export class RateTable {
  private readonly byPair = new Map<string, RateQuote[]>();

  /** Quotes `from → to` from `day` on, replacing a quote for the same pair and day. */
  set(day: string, from: string, to: string, ppm: number): void {
    assertDay(day);
    assertCurrency(from);
    assertCurrency(to);
    if (from === to) {
      throw new LedgerError('invalid_rate', 'a currency has no rate to itself');
    }
    if (!Number.isSafeInteger(ppm) || ppm <= 0) {
      throw new LedgerError('invalid_rate', `a rate is a positive whole number of ppm, not ${String(ppm)}`);
    }
    const key = pairKey(from, to);
    const quotes = (this.byPair.get(key) ?? []).filter((quote) => quote.day !== day);
    quotes.push({ day, from, to, ppm });
    quotes.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    this.byPair.set(key, quotes);
  }

  /** The rate in force on `day`: the latest quote on or before it. */
  rateOn(day: string, from: string, to: string): number {
    assertDay(day);
    if (from === to) {
      return PPM;
    }
    let inForce: RateQuote | undefined;
    for (const quote of this.byPair.get(pairKey(from, to)) ?? []) {
      if (isOnOrBefore(quote.day, day)) {
        inForce = quote;
      }
    }
    if (inForce === undefined) {
      throw new LedgerError('no_rate', `no ${from} to ${to} rate on or before ${day}`);
    }
    return inForce.ppm;
  }

  /** `amount` in `to` at the rate in force on `day`, rounded half to even. The same currency is unchanged. */
  convert(amount: Money, to: string, day: string): Money {
    if (amount.currency === to) {
      return amount;
    }
    return money(to, scaleHalfEven(amount.minor, this.rateOn(day, amount.currency, to), PPM));
  }

  /** Every quote, by pair and then by day. */
  quotes(): RateQuote[] {
    return [...this.byPair.keys()].sort().flatMap((key) => [...(this.byPair.get(key) ?? [])]);
  }
}
