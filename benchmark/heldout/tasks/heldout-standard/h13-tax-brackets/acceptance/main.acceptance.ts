// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { incomeTax } from '../snapshot/src/tax.js';

const BRACKETS = [
  { upToCents: 1_000_000, ratePercent: 0 },
  { upToCents: 4_000_000, ratePercent: 20 },
  { upToCents: null, ratePercent: 40 },
];

describe('incomeTax', () => {
  it('taxes each part of the income at its own bracket', () => {
    expect(incomeTax(0, BRACKETS)).toBe(0);
    expect(incomeTax(500_000, BRACKETS)).toBe(0);
    expect(incomeTax(1_000_000, BRACKETS)).toBe(0);
    expect(incomeTax(2_500_000, BRACKETS)).toBe(300_000);
    expect(incomeTax(4_000_000, BRACKETS)).toBe(600_000);
    expect(incomeTax(5_000_000, BRACKETS)).toBe(1_000_000);
  });

  it('rounds each bracket to whole cents, a half cent up, and then sums', () => {
    const odd = [
      { upToCents: 1_000, ratePercent: 12.5 },
      { upToCents: null, ratePercent: 33 },
    ];
    expect(incomeTax(1_001, odd)).toBe(125);
    expect(incomeTax(1_003, odd)).toBe(126);
    expect(incomeTax(1, [{ upToCents: null, ratePercent: 50 }])).toBe(1);
    expect(incomeTax(3, [{ upToCents: null, ratePercent: 50 }])).toBe(2);
    expect(
      incomeTax(3, [
        { upToCents: 1, ratePercent: 50 },
        { upToCents: null, ratePercent: 50 },
      ]),
    ).toBe(2);
  });

  it('refuses brackets and incomes it cannot tax', () => {
    expect(() => incomeTax(100, [])).toThrow(RangeError);
    expect(() => incomeTax(100, [{ upToCents: 1_000, ratePercent: 10 }])).toThrow(RangeError);
    expect(() =>
      incomeTax(100, [
        { upToCents: 1_000, ratePercent: 10 },
        { upToCents: 1_000, ratePercent: 20 },
        { upToCents: null, ratePercent: 30 },
      ]),
    ).toThrow(RangeError);
    expect(() =>
      incomeTax(100, [
        { upToCents: null, ratePercent: 10 },
        { upToCents: null, ratePercent: 20 },
      ]),
    ).toThrow(RangeError);
    expect(() => incomeTax(100, [{ upToCents: null, ratePercent: 101 }])).toThrow(RangeError);
    expect(() => incomeTax(100, [{ upToCents: null, ratePercent: -1 }])).toThrow(RangeError);
    expect(() => incomeTax(-1, BRACKETS)).toThrow(RangeError);
    expect(() => incomeTax(1.5, BRACKETS)).toThrow(RangeError);
  });
});
