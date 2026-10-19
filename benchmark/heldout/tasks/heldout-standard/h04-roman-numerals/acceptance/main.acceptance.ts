// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { fromRoman, toRoman } from '../snapshot/src/roman.js';

describe('roman numerals', () => {
  it('writes the standard subtractive form', () => {
    expect(toRoman(1994)).toBe('MCMXCIV');
    expect(toRoman(3999)).toBe('MMMCMXCIX');
    expect(toRoman(2026)).toBe('MMXXVI');
    expect([4, 9, 40, 90, 400, 900].map(toRoman)).toEqual(['IV', 'IX', 'XL', 'XC', 'CD', 'CM']);
    expect(toRoman(1)).toBe('I');
  });

  it('refuses a number it cannot write', () => {
    for (const n of [0, 4000, -1, 1.5, Number.NaN]) {
      expect(() => toRoman(n)).toThrow(RangeError);
    }
  });

  it('reads back exactly what it writes, for every number', () => {
    for (let n = 1; n <= 3999; n += 1) {
      expect(fromRoman(toRoman(n))).toBe(n);
    }
  });

  it('refuses anything that is not the canonical form', () => {
    for (const text of ['', 'IIII', 'IC', 'VX', 'MMMM', 'mcm', 'XM', 'IIV', 'VV', 'MCMXCIV ', 'ABC']) {
      expect(() => fromRoman(text)).toThrow(SyntaxError);
    }
  });
});
