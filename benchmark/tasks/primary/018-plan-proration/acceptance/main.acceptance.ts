// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { prorationCharge } from '../snapshot/src/proration.js';

describe('plan change proration', () => {
  it('charges the difference for the unused part of the period on an upgrade', () => {
    expect(prorationCharge({ oldPriceMinor: 3000, newPriceMinor: 6000, periodDays: 30, daysUsed: 10 })).toBe(2000);
  });

  it('credits the difference on a downgrade', () => {
    expect(prorationCharge({ oldPriceMinor: 6000, newPriceMinor: 3000, periodDays: 30, daysUsed: 10 })).toBe(-2000);
  });

  it('rounds credit and charge half-up, separately', () => {
    expect(prorationCharge({ oldPriceMinor: 1000, newPriceMinor: 2000, periodDays: 3, daysUsed: 1 })).toBe(666);
    expect(prorationCharge({ oldPriceMinor: 0, newPriceMinor: 5, periodDays: 2, daysUsed: 1 })).toBe(3);
  });

  it('charges nothing at the end of the period and the full difference at its start', () => {
    expect(prorationCharge({ oldPriceMinor: 1000, newPriceMinor: 5000, periodDays: 30, daysUsed: 30 })).toBe(0);
    expect(prorationCharge({ oldPriceMinor: 1000, newPriceMinor: 5000, periodDays: 30, daysUsed: 0 })).toBe(4000);
  });

  it('refuses an impossible change, naming the field', () => {
    expect(() => prorationCharge({ oldPriceMinor: 1, newPriceMinor: 1, periodDays: 30, daysUsed: 31 })).toThrow(/daysUsed/);
    expect(() => prorationCharge({ oldPriceMinor: 1, newPriceMinor: 1, periodDays: 0, daysUsed: 0 })).toThrow(/periodDays/);
    expect(() => prorationCharge({ oldPriceMinor: -1, newPriceMinor: 1, periodDays: 30, daysUsed: 0 })).toThrow(/oldPriceMinor/);
    expect(() => prorationCharge({ oldPriceMinor: 1, newPriceMinor: 1.5, periodDays: 30, daysUsed: 0 })).toThrow(RangeError);
  });
});
