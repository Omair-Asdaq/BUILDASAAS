import { describe, expect, it } from 'vitest';
import {
  BILLING_TRANSITIONS,
  applyBillingEvent,
  prorateUpgrade,
  validateBilling,
} from './index.js';

describe('billing state machine', () => {
  it('walks the full lifecycle', () => {
    let state = applyBillingEvent('trial', 'trial_end');
    expect(state).toBe('active');
    state = applyBillingEvent(state, 'payment_failed');
    expect(state).toBe('past_due');
    state = applyBillingEvent(state, 'payment_succeeded');
    expect(state).toBe('active');
    expect(applyBillingEvent(state, 'cancel')).toBe('canceled');
    expect(applyBillingEvent('canceled', 'reactivate')).toBe('active');
  });

  it('rejects invalid transitions', () => {
    expect(() => applyBillingEvent('trial', 'payment_failed')).toThrow(/invalid billing transition/);
  });

  it('has every state reachable from trial', () => {
    expect(validateBilling()).toEqual({ complete: true, unreachable: [] });
    expect(Object.keys(BILLING_TRANSITIONS)).toHaveLength(4);
  });

  it('prorates a mid-cycle upgrade by remaining period', () => {
    const credit = prorateUpgrade({ fromTierUsd: 29, toTierUsd: 199, daysRemaining: 15, periodDays: 30 });
    expect(credit).toBeCloseTo((199 - 29) * 0.5, 6);
  });
});
