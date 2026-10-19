import { describe, expect, it } from 'vitest';

import { UsageAlerts } from './alerts.js';
import { Billing } from './billing.js';
import { BillingError } from './errors.js';
import { formatCents, formatMicros, microsToCents } from './money.js';
import { period, periodOf } from './periods.js';
import { PlanCatalog } from './plans.js';
import { charge } from './pricing.js';
import { renderInvoice } from './render.js';
import { revenueByMetric, revenueByPlan } from './report.js';

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof BillingError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a BillingError');
}

/** Billing on a clock that reads `now.at`, with one plan, and usage reported under fresh keys. */
function setup(at = '2026-10-20T12:00:00.000Z') {
  const now = { at };
  const billing = new Billing(() => new Date(now.at));
  billing.catalog.add({
    id: 'scale',
    name: 'Scale',
    baseFeeCents: 4900,
    metered: [
      { metric: 'api_calls', unitPriceMicros: 300 },
      { metric: 'exports', unitPriceMicros: 5000 },
    ],
  });
  let keys = 0;
  const use = (customerId: string, quantity: number, metric = 'api_calls', when = '2026-10-05T09:00:00.000Z') =>
    billing.meter.record({ customerId, metric, quantity, at: when, key: `k${String((keys += 1))}` });
  return { now, billing, use };
}

const OCTOBER = period('2026-10');

describe('money and periods', () => {
  it('rounds micros to cents half up, and formats amounts', () => {
    expect(microsToCents(5000)).toBe(1);
    expect(microsToCents(4999)).toBe(0);
    expect(microsToCents(15_000)).toBe(2);
    expect(microsToCents(3_703_500)).toBe(370);
    expect(code(() => microsToCents(-1))).toBe('invalid_input');
    expect(code(() => microsToCents(1.5))).toBe('invalid_input');
    expect(formatCents(123_456)).toBe('1,234.56');
    expect(formatCents(5)).toBe('0.05');
    expect(formatMicros(300)).toBe('0.0003');
    expect(formatMicros(2_500_000)).toBe('2.50');
  });

  it('bills calendar months, the last one running into the next year', () => {
    expect(period('2026-10')).toEqual({ start: '2026-10-01', end: '2026-11-01' });
    expect(period('2026-12')).toEqual({ start: '2026-12-01', end: '2027-01-01' });
    expect(periodOf(new Date('2026-02-28T23:59:59.000Z'))).toEqual({ start: '2026-02-01', end: '2026-03-01' });
    expect(code(() => period('2026-13'))).toBe('invalid_input');
  });
});

describe('the catalog, the meter and subscriptions', () => {
  it('keeps plans, and hands out copies', () => {
    const catalog = new PlanCatalog();
    const plan = catalog.add({
      id: 'basic',
      name: ' Basic ',
      baseFeeCents: 900,
      metered: [{ metric: 'api_calls', unitPriceMicros: 400 }],
    });
    expect(plan.name).toBe('Basic');
    plan.metered.length = 0;
    expect(catalog.get('basic').metered).toHaveLength(1);
    expect(catalog.list().map((entry) => entry.id)).toEqual(['basic']);
  });

  it('refuses a plan it cannot price, and keeps nothing of it', () => {
    const catalog = new PlanCatalog();
    expect(code(() => catalog.add({ id: 'B', name: 'x', baseFeeCents: 0, metered: [] }))).toBe('invalid_input');
    expect(code(() => catalog.add({ id: 'basic', name: 'Basic', baseFeeCents: -1, metered: [] }))).toBe(
      'invalid_input',
    );
    expect(
      code(() =>
        catalog.add({ id: 'basic', name: 'Basic', baseFeeCents: 0, metered: [{ metric: 'api_calls', unitPriceMicros: -3 }] }),
      ),
    ).toBe('invalid_input');
    expect(
      code(() =>
        catalog.add({
          id: 'basic',
          name: 'Basic',
          baseFeeCents: 0,
          metered: [
            { metric: 'api_calls', unitPriceMicros: 3 },
            { metric: 'api_calls', unitPriceMicros: 4 },
          ],
        }),
      ),
    ).toBe('invalid_input');
    expect(catalog.list()).toEqual([]);
    catalog.add({ id: 'basic', name: 'Basic', baseFeeCents: 0, metered: [] });
    expect(code(() => catalog.add({ id: 'basic', name: 'Basic', baseFeeCents: 0, metered: [] }))).toBe('duplicate');
    expect(code(() => catalog.get('pro'))).toBe('not_found');
  });

  it('counts a usage event once, however often it is delivered', () => {
    const { billing } = setup();
    const event = { customerId: 'acme', metric: 'api_calls', quantity: 40, at: '2026-10-02T10:00:00.000Z', key: 'evt-1' };
    expect(billing.meter.record(event)).toBe(true);
    expect(billing.meter.record({ ...event })).toBe(false);
    billing.meter.record({ ...event, key: 'evt-2', at: '2026-11-01T00:00:00.000Z' });
    expect(billing.meter.total('acme', 'api_calls', OCTOBER.start, OCTOBER.end)).toBe(40);
    expect(billing.meter.history('acme')).toHaveLength(2);
    expect(code(() => billing.meter.record({ ...event, key: 'evt-3', quantity: 0 }))).toBe('invalid_input');
    expect(code(() => billing.meter.record({ ...event, key: 'evt-4', at: 'yesterday' }))).toBe('invalid_input');
  });

  it('subscribes a customer to one plan', () => {
    const { billing } = setup();
    expect(billing.subscriptions.subscribe('acme', 'scale', '2026-09-01')).toEqual({
      customerId: 'acme',
      planId: 'scale',
      since: '2026-09-01',
    });
    expect(code(() => billing.subscriptions.subscribe('acme', 'scale', '2026-09-01'))).toBe('duplicate');
    expect(code(() => billing.subscriptions.subscribe('bolt', 'pro', '2026-09-01'))).toBe('not_found');
    expect(code(() => billing.subscriptions.subscribe('Bolt', 'scale', '2026-09-01'))).toBe('invalid_input');
    expect(code(() => billing.subscriptions.get('cyan'))).toBe('not_found');
  });
});

describe('pricing and invoices', () => {
  it('charges a flat price for every unit, rounded once', () => {
    expect(charge({ metric: 'api_calls', unitPriceMicros: 300 }, 12_345)).toMatchObject([
      { metric: 'api_calls', quantity: 12_345, unitPriceMicros: 300, amountCents: 370 },
    ]);
  });

  it('opens a draft with the base fee and a line per metric, for the period’s usage only', () => {
    const { billing, use } = setup();
    billing.subscriptions.subscribe('acme', 'scale', '2026-09-01');
    use('acme', 12_345);
    use('acme', 1, 'exports');
    use('acme', 9_000, 'api_calls', '2026-09-30T23:59:59.000Z');
    const invoice = billing.invoices.open('acme', OCTOBER);
    expect(invoice).toMatchObject({ id: 'acme-2026-10', status: 'draft', planId: 'scale', finalizedAt: null });
    expect(invoice.lines).toMatchObject([
      { item: 'base', quantity: 1, unitPriceMicros: null, amountCents: 4900 },
      { item: 'api_calls', quantity: 12_345, unitPriceMicros: 300, amountCents: 370 },
      { item: 'exports', quantity: 1, unitPriceMicros: 5000, amountCents: 1 },
    ]);
    expect(invoice.totalCents).toBe(5271);
  });

  it('follows usage while a draft, and never changes once finalized', () => {
    const { now, billing, use } = setup();
    billing.subscriptions.subscribe('acme', 'scale', '2026-09-01');
    use('acme', 1_000);
    billing.invoices.open('acme', OCTOBER);
    use('acme', 1_000);
    expect(billing.invoices.refresh('acme-2026-10').totalCents).toBe(4960);
    now.at = '2026-10-31T23:00:00.000Z';
    const finalized = billing.invoices.finalize('acme-2026-10');
    expect(finalized).toMatchObject({ status: 'finalized', finalizedAt: '2026-10-31T23:00:00.000Z', totalCents: 4960 });
    use('acme', 5_000, 'api_calls', '2026-10-31T23:30:00.000Z');
    expect(code(() => billing.invoices.refresh('acme-2026-10'))).toBe('invalid_state');
    expect(code(() => billing.invoices.finalize('acme-2026-10'))).toBe('invalid_state');
    expect(billing.invoices.get('acme-2026-10')).toEqual(finalized);
  });

  it('opens one invoice per customer and period, and only for a subscribed customer', () => {
    const { billing } = setup();
    billing.subscriptions.subscribe('acme', 'scale', '2026-11-15');
    expect(code(() => billing.invoices.open('acme', OCTOBER))).toBe('invalid_input');
    expect(code(() => billing.invoices.open('bolt', OCTOBER))).toBe('not_found');
    billing.invoices.open('acme', period('2026-11'));
    expect(code(() => billing.invoices.open('acme', period('2026-11')))).toBe('duplicate');
    expect(code(() => billing.invoices.get('acme-2026-10'))).toBe('not_found');
  });
});

describe('periods of billing', () => {
  it('opens the current period once for every subscribed customer, and closes it', () => {
    const { billing, use } = setup();
    billing.subscriptions.subscribe('bolt', 'scale', '2026-09-01');
    billing.subscriptions.subscribe('acme', 'scale', '2026-10-10');
    billing.subscriptions.subscribe('cyan', 'scale', '2026-11-01');
    use('acme', 100);
    expect(billing.currentPeriod()).toEqual(OCTOBER);
    expect(billing.openPeriod().map((invoice) => invoice.id)).toEqual(['acme-2026-10', 'bolt-2026-10']);
    expect(billing.openPeriod()).toEqual([]);
    expect(billing.close(OCTOBER).map((invoice) => [invoice.id, invoice.status])).toEqual([
      ['acme-2026-10', 'finalized'],
      ['bolt-2026-10', 'finalized'],
    ]);
    expect(billing.close(OCTOBER)).toEqual([]);
  });
});

describe('reading invoices', () => {
  it('renders an invoice as text', () => {
    const { billing, use } = setup();
    billing.subscriptions.subscribe('acme', 'scale', '2026-09-01');
    use('acme', 12_345);
    const text = renderInvoice(billing.invoices.open('acme', OCTOBER));
    const rows = text.split('\n');
    expect(rows[0]).toBe('Invoice acme-2026-10 — acme, 2026-10 (draft)');
    expect(rows).toHaveLength(5);
    expect(text).toContain('12,345 × 0.0003');
    expect(rows[4]).toMatch(/^Total\s+52\.70$/);
  });

  it('reports revenue from finalized invoices only', () => {
    const { billing, use } = setup();
    billing.subscriptions.subscribe('acme', 'scale', '2026-09-01');
    billing.subscriptions.subscribe('bolt', 'scale', '2026-09-01');
    use('acme', 2_000);
    use('bolt', 1_000);
    billing.openPeriod();
    billing.invoices.finalize('acme-2026-10');
    const invoices = billing.invoices.list(OCTOBER);
    expect(revenueByPlan(invoices)).toEqual([{ planId: 'scale', invoices: 1, totalCents: 4960 }]);
    expect(revenueByMetric(invoices)).toEqual([
      { metric: 'api_calls', quantity: 2_000, amountCents: 60 },
      { metric: 'exports', quantity: 0, amountCents: 0 },
    ]);
  });
});
describe('usage alerts', () => {
  it('are due once per period, when the usage reaches their threshold', () => {
    const { billing, use } = setup();
    const alerts = new UsageAlerts(billing.meter);
    alerts.set({ customerId: 'acme', metric: 'api_calls', threshold: 5_000 });
    alerts.set({ customerId: 'acme', metric: 'api_calls', threshold: 1_000 });
    expect(code(() => alerts.set({ customerId: 'acme', metric: 'api_calls', threshold: 1_000 }))).toBe('duplicate');
    expect(code(() => alerts.set({ customerId: 'acme', metric: 'api_calls', threshold: 0 }))).toBe('invalid_input');
    use('acme', 999);
    expect(alerts.due(OCTOBER)).toEqual([]);
    use('acme', 1);
    expect(alerts.due(OCTOBER)).toEqual([{ customerId: 'acme', metric: 'api_calls', threshold: 1_000, used: 1_000 }]);
    use('acme', 10_000);
    expect(alerts.due(OCTOBER).map((alert) => alert.threshold)).toEqual([5_000]);
    expect(alerts.due(OCTOBER)).toEqual([]);
    use('acme', 1_200, 'api_calls', '2026-11-03T08:00:00.000Z');
    expect(alerts.due(period('2026-11')).map((alert) => alert.threshold)).toEqual([1_000]);
  });
});
