export type BillingState = 'trial' | 'active' | 'past_due' | 'canceled';
export type BillingEvent = 'trial_end' | 'payment_succeeded' | 'payment_failed' | 'cancel' | 'reactivate';

/** Billing lifecycle state machine (ROADMAP 3.9). */
export const BILLING_TRANSITIONS: Record<BillingState, Partial<Record<BillingEvent, BillingState>>> = {
  trial: { trial_end: 'active', cancel: 'canceled' },
  active: { payment_failed: 'past_due', cancel: 'canceled' },
  past_due: { payment_succeeded: 'active', cancel: 'canceled' },
  canceled: { reactivate: 'active' },
};

export const BILLING_STATES: BillingState[] = ['trial', 'active', 'past_due', 'canceled'];

export function applyBillingEvent(state: BillingState, event: BillingEvent): BillingState {
  const next = BILLING_TRANSITIONS[state][event];
  if (next === undefined) {
    throw new Error(`invalid billing transition: ${state} --${event}-->`);
  }
  return next;
}

/** Every state must be reachable from `trial`. */
export function validateBilling(): { complete: boolean; unreachable: BillingState[] } {
  const seen = new Set<BillingState>(['trial']);
  const queue: BillingState[] = ['trial'];
  while (queue.length > 0) {
    const state = queue.shift() as BillingState;
    for (const next of Object.values(BILLING_TRANSITIONS[state])) {
      if (next !== undefined && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  const unreachable = BILLING_STATES.filter((state) => !seen.has(state));
  return { complete: unreachable.length === 0, unreachable };
}

export interface BillingProration {
  fromTierUsd: number;
  toTierUsd: number;
  /** Days remaining in the current period. */
  daysRemaining: number;
  /** Days in the current period. */
  periodDays: number;
}

/** Straight-line proration credit for a mid-cycle tier change. */
export function prorateUpgrade(input: BillingProration): number {
  const delta = input.toTierUsd - input.fromTierUsd;
  const fraction = Math.max(0, Math.min(1, input.daysRemaining / input.periodDays));
  return delta * fraction;
}
