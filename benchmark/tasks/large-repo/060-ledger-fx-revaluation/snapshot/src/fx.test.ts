import { describe, expect, it } from 'vitest';

import { LedgerError } from './errors.js';
import { convert, divideHalfEven } from './fx/convert.js';
import { RateTable, formatRate, invertRate, parseRate } from './fx/rates.js';
import { money } from './money.js';

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof LedgerError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a LedgerError');
}

describe('conversion', () => {
  it('rounds half to even, in both directions', () => {
    const half = parseRate('0.5');
    expect(convert(money(1, 'USD'), 'EUR', half).amount).toBe(0);
    expect(convert(money(3, 'USD'), 'EUR', half).amount).toBe(2);
    expect(convert(money(5, 'USD'), 'EUR', half).amount).toBe(2);
    expect(convert(money(-3, 'USD'), 'EUR', half).amount).toBe(-2);
    expect(divideHalfEven(7n, 2n)).toBe(4n);
    expect(divideHalfEven(-7n, 2n)).toBe(-4n);
  });

  it('respects each currency minor unit', () => {
    expect(convert(money(1_000, 'JPY'), 'EUR', parseRate('0.0061'))).toEqual({ amount: 610, currency: 'EUR' });
    expect(convert(money(1_234, 'KWD'), 'EUR', parseRate('3'))).toEqual({ amount: 370, currency: 'EUR' });
    expect(convert(money(250, 'EUR'), 'EUR', parseRate('7'))).toEqual({ amount: 250, currency: 'EUR' });
  });
});

describe('rates', () => {
  it('parses, formats and inverts rates in millionths', () => {
    expect(parseRate('1.0845')).toBe(1_084_500n);
    expect(formatRate(1_084_500n)).toBe('1.084500');
    expect(refusal(() => parseRate('1.0000001'))).toBe('invalid_rate');
    expect(refusal(() => parseRate('0'))).toBe('invalid_rate');
    expect(refusal(() => parseRate('-1'))).toBe('invalid_rate');
    expect(invertRate(2_000_000n)).toBe(500_000n);
    expect(invertRate(3_000_000n)).toBe(333_333n);
  });

  it('reads a pair the other way round when only that direction is known', () => {
    const rates = new RateTable();
    rates.set('EUR', 'USD', '2026-01-01', '1.10');
    expect(rates.find('USD', 'EUR', '2026-01-03')).toEqual({ micros: 909_091n, date: '2026-01-01', inverted: true });
    expect(rates.find('USD', 'EUR', '2025-12-31')).toBeUndefined();
    expect(refusal(() => rates.require('USD', 'GBP', '2026-01-03'))).toBe('missing_rate');
  });

  it('prefers the more recent of the direct and the inverse rate', () => {
    const rates = new RateTable();
    rates.set('USD', 'EUR', '2026-01-01', '0.90');
    rates.set('EUR', 'USD', '2026-01-05', '1.25');
    expect(rates.find('USD', 'EUR', '2026-01-04')?.micros).toBe(900_000n);
    expect(rates.find('USD', 'EUR', '2026-01-06')).toEqual({ micros: 800_000n, date: '2026-01-05', inverted: true });
    rates.set('USD', 'EUR', '2026-01-05', '0.81');
    expect(rates.find('USD', 'EUR', '2026-01-06')?.micros).toBe(810_000n);
  });
});
