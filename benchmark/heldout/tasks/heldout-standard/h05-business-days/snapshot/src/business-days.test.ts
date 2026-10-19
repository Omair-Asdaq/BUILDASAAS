import { describe, expect, it } from 'vitest';

import { addBusinessDays } from './business-days.js';

describe('addBusinessDays', () => {
  it('skips the weekend after a Friday', () => {
    expect(addBusinessDays('2026-10-16', 1)).toBe('2026-10-19');
  });

  it('counts a working week from a Monday', () => {
    expect(addBusinessDays('2026-10-12', 4)).toBe('2026-10-16');
  });

  it('returns the start date for zero days', () => {
    expect(addBusinessDays('2026-10-14', 0)).toBe('2026-10-14');
  });

  it('refuses a date that is not a date, and a fractional count', () => {
    expect(() => addBusinessDays('2026-02-30', 1)).toThrow(RangeError);
    expect(() => addBusinessDays('16/10/2026', 1)).toThrow(RangeError);
    expect(() => addBusinessDays('2026-10-16', 1.5)).toThrow(RangeError);
  });
});
