// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { addBusinessDays } from '../snapshot/src/business-days.js';

// 2026-10-16 is a Friday; 2026-12-31 is a Thursday.
describe('addBusinessDays, after the fix', () => {
  it('lands on the first business day after a weekend start', () => {
    expect(addBusinessDays('2026-10-17', 1)).toBe('2026-10-19');
    expect(addBusinessDays('2026-10-18', 1)).toBe('2026-10-19');
    expect(addBusinessDays('2026-10-17', 2)).toBe('2026-10-20');
  });

  it('skips holidays', () => {
    expect(addBusinessDays('2026-10-16', 1, ['2026-10-19'])).toBe('2026-10-20');
    expect(addBusinessDays('2026-12-31', 1, ['2027-01-01'])).toBe('2027-01-04');
    expect(addBusinessDays('2026-10-16', 5)).toBe('2026-10-23');
  });

  it('counts backwards for a negative count', () => {
    expect(addBusinessDays('2026-10-19', -1)).toBe('2026-10-16');
    expect(addBusinessDays('2026-10-19', -1, ['2026-10-16'])).toBe('2026-10-15');
    expect(addBusinessDays('2026-10-18', -1)).toBe('2026-10-16');
    expect(addBusinessDays('2027-01-04', -2, ['2027-01-01'])).toBe('2026-12-30');
  });

  it('returns the start date for zero, even on a weekend', () => {
    expect(addBusinessDays('2026-10-18', 0)).toBe('2026-10-18');
  });

  it('still refuses what it cannot read', () => {
    expect(() => addBusinessDays('2026-13-01', 1)).toThrow(RangeError);
    expect(() => addBusinessDays('2026-10-16', -0.5)).toThrow(RangeError);
  });
});
