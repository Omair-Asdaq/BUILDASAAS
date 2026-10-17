import { compareDays, contains, periodFrom, type Period } from './calendar.js';
import { BillingError } from './errors.js';
import type { Plan } from './plans.js';

export type SubscriptionStatus = 'active' | 'canceled';

export interface Subscription {
  readonly id: string;
  readonly customerId: string;
  readonly planId: string;
  readonly status: SubscriptionStatus;
  /** The day of the month every period starts on: the day it started. A shorter month ends on its last day. */
  readonly anchorDay: number;
  /** The period billed last: the current one. */
  readonly period: Period;
  readonly canceledOn: string | null;
}

export function startSubscription(id: string, customerId: string, plan: Plan, day: string): Subscription {
  const anchorDay = Number(day.slice(8, 10));
  return {
    id,
    customerId,
    planId: plan.id,
    status: 'active',
    anchorDay,
    period: periodFrom(day, plan.interval, anchorDay),
    canceledOn: null,
  };
}

export function assertActive(subscription: Subscription): void {
  if (subscription.status === 'canceled') {
    throw new BillingError(
      'subscription_canceled',
      `subscription ${subscription.id} was canceled on ${String(subscription.canceledOn)}`,
    );
  }
}

/** The subscription in its next period: it starts where the current one ends. */
export function renewSubscription(subscription: Subscription, plan: Plan): Subscription {
  assertActive(subscription);
  if (plan.id !== subscription.planId) {
    throw new Error(`subscription ${subscription.id} is on plan '${subscription.planId}', not '${plan.id}'`);
  }
  return { ...subscription, period: periodFrom(subscription.period.end, plan.interval, subscription.anchorDay) };
}

export function cancelSubscription(subscription: Subscription, day: string): Subscription {
  assertActive(subscription);
  if (compareDays(day, subscription.period.start) < 0) {
    throw new BillingError('invalid_day', `cannot cancel before the current period starts (${subscription.period.start})`);
  }
  return { ...subscription, status: 'canceled', canceledOn: day };
}

/** The subscription on plan `to` from `day`, a day of its current period; the period itself does not move. */
export function changeSubscriptionPlan(subscription: Subscription, from: Plan, to: Plan, day: string): Subscription {
  assertActive(subscription);
  if (to.id === from.id) {
    throw new BillingError('same_plan', `subscription ${subscription.id} is already on plan '${to.id}'`);
  }
  if (to.price.currency !== from.price.currency) {
    throw new BillingError('currency_mismatch', `plan '${to.id}' is billed in ${to.price.currency}, not ${from.price.currency}`);
  }
  if (to.interval !== from.interval) {
    throw new BillingError('interval_mismatch', `plan '${to.id}' is billed every ${to.interval}, not every ${from.interval}`);
  }
  if (!contains(subscription.period, day)) {
    throw new BillingError(
      'outside_period',
      `${day} is outside the current period (${subscription.period.start} to ${subscription.period.end})`,
    );
  }
  return { ...subscription, planId: to.id };
}
