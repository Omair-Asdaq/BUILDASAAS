import { add, scale, zero, type Money } from './money.js';
import type { PlanCatalog } from './plans.js';
import type { Subscription } from './subscription.js';

export interface PlanRevenue {
  readonly planId: string;
  readonly subscriptions: number;
  readonly monthly: Money;
}

export interface RevenueReport {
  readonly currency: string;
  readonly byPlan: readonly PlanRevenue[];
  readonly total: Money;
}

/**
 * Monthly recurring revenue in one currency: each active subscription's price per month (a yearly price
 * over twelve, rounded), per plan and in total. A canceled subscription is not recurring revenue, and a
 * subscription billed in another currency belongs to that currency's report.
 */
export function monthlyRecurringRevenue(
  subscriptions: readonly Subscription[],
  catalog: PlanCatalog,
  currency: string,
): RevenueReport {
  const byPlan = new Map<string, { subscriptions: number; monthly: Money }>();
  for (const subscription of subscriptions) {
    if (subscription.status !== 'active') {
      continue;
    }
    const plan = catalog.get(subscription.planId);
    if (plan.price.currency !== currency) {
      continue;
    }
    const monthly = plan.interval === 'year' ? scale(plan.price, 1, 12) : plan.price;
    const entry = byPlan.get(plan.id) ?? { subscriptions: 0, monthly: zero(currency) };
    byPlan.set(plan.id, { subscriptions: entry.subscriptions + 1, monthly: add(entry.monthly, monthly) });
  }
  const rows = [...byPlan.entries()]
    .map(([planId, entry]) => ({ planId, ...entry }))
    .sort((a, b) => (a.planId < b.planId ? -1 : a.planId > b.planId ? 1 : 0));
  return { currency, byPlan: rows, total: rows.reduce((total, row) => add(total, row.monthly), zero(currency)) };
}
