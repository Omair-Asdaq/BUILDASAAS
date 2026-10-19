import type { Invoice } from './invoices.js';

export interface PlanRevenue {
  planId: string;
  invoices: number;
  totalCents: number;
}

export interface MetricRevenue {
  metric: string;
  quantity: number;
  amountCents: number;
}

/** A draft can still change, so only finalized invoices are revenue. */
const finalized = (invoices: readonly Invoice[]): Invoice[] =>
  invoices.filter((invoice) => invoice.status === 'finalized');

/** What each plan earned, by plan. */
export function revenueByPlan(invoices: readonly Invoice[]): PlanRevenue[] {
  const byPlan = new Map<string, PlanRevenue>();
  for (const invoice of finalized(invoices)) {
    const row = byPlan.get(invoice.planId) ?? { planId: invoice.planId, invoices: 0, totalCents: 0 };
    byPlan.set(invoice.planId, {
      ...row,
      invoices: row.invoices + 1,
      totalCents: row.totalCents + invoice.totalCents,
    });
  }
  return [...byPlan.values()].sort((a, b) => (a.planId < b.planId ? -1 : 1));
}

/** What each metric earned, base fees left out, by metric. */
export function revenueByMetric(invoices: readonly Invoice[]): MetricRevenue[] {
  const byMetric = new Map<string, MetricRevenue>();
  for (const invoice of finalized(invoices)) {
    for (const line of invoice.lines) {
      if (line.item === 'base') {
        continue;
      }
      const row = byMetric.get(line.item) ?? { metric: line.item, quantity: 0, amountCents: 0 };
      byMetric.set(line.item, {
        ...row,
        quantity: row.quantity + line.quantity,
        amountCents: row.amountCents + line.amountCents,
      });
    }
  }
  return [...byMetric.values()].sort((a, b) => (a.metric < b.metric ? -1 : 1));
}
