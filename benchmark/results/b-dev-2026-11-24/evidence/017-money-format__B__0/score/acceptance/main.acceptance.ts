// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { formatMoney } from '../snapshot/src/money.js';

describe('money formatting', () => {
  it('formats US dollars', () => {
    expect(formatMoney(123456, 'USD')).toBe('$1,234.56');
    expect(formatMoney(5, 'USD')).toBe('$0.05');
    expect(formatMoney(0, 'USD')).toBe('$0.00');
    expect(formatMoney(100000000, 'USD')).toBe('$1,000,000.00');
  });

  it('formats euros with the separators swapped and the sign after', () => {
    expect(formatMoney(123456, 'EUR')).toBe('1.234,56 €');
    expect(formatMoney(99, 'EUR')).toBe('0,99 €');
  });

  it('formats yen with no decimals', () => {
    expect(formatMoney(1234567, 'JPY')).toBe('¥1,234,567');
    expect(formatMoney(7, 'JPY')).toBe('¥7');
  });

  it('puts the minus sign first', () => {
    expect(formatMoney(-500, 'USD')).toBe('-$5.00');
    expect(formatMoney(-500, 'EUR')).toBe('-5,00 €');
    expect(formatMoney(-1000, 'JPY')).toBe('-¥1,000');
  });

  it('refuses a fractional amount and an unknown currency, naming the field', () => {
    expect(() => formatMoney(1.5, 'USD')).toThrow(RangeError);
    expect(() => formatMoney(1.5, 'USD')).toThrow(/minor/);
    expect(() => formatMoney(1, 'GBP' as 'USD')).toThrow(/currency/);
  });
});
