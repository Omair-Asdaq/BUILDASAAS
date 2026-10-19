// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { Billing } from '../snapshot/src/billing.js';
import { BillingError } from '../snapshot/src/errors.js';
import { period } from '../snapshot/src/periods.js';
import { renderInvoice } from '../snapshot/src/render.js';
import { revenueByMetric } from '../snapshot/src/report.js';

// The change under test is new API; it is reached through a loose view.
type Tier = { upTo: number | null; unitPriceMicros: number };
type Price = { metric: string; unitPriceMicros: number } | { metric: string; tiers: Tier[] };
type Line = { item: string; tier?: number | null; quantity: number; unitPriceMicros: number | null; amountCents: number };
type PlanInput = { id: string; name: string; baseFeeCents: number; metered: Price[] };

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

const TIERS: Tier[] = [
  { upTo: 1_000, unitPriceMicros: 0 },
  { upTo: 100_000, unitPriceMicros: 245 },
  { upTo: null, unitPriceMicros: 120 },
];
const OCTOBER = period('2026-10');

function setup() {
  const billing = new Billing(() => new Date('2026-10-20T12:00:00.000Z'));
  const catalog = billing.catalog as unknown as {
    add(plan: PlanInput): unknown;
    get(id: string): { metered: Price[] };
  };
  const repricing = billing as unknown as { reprice(planId: string, price: Price): unknown };
  let keys = 0;
  return {
    billing,
    addPlan: (plan: PlanInput) => catalog.add(plan),
    plan: (id: string) => catalog.get(id),
    reprice: (planId: string, price: Price) => repricing.reprice(planId, price),
    use(customerId: string, quantity: number, at = '2026-10-05T09:00:00.000Z', metric = 'api_calls') {
      billing.meter.record({ customerId, metric, quantity, at, key: `k${String((keys += 1))}` });
    },
    subscribe(...customers: string[]) {
      for (const customer of customers) {
        billing.subscriptions.subscribe(customer, 'scale', '2026-09-01');
      }
    },
    linesOf: (invoiceId: string, item = 'api_calls'): Line[] =>
      (billing.invoices.get(invoiceId).lines as Line[]).filter((line) => line.item === item),
  };
}

describe('tiered prices', () => {
  it('charge each unit at the price of the tier it falls in, a line per tier, each line rounded on its own', () => {
    const t = setup();
    t.addPlan({ id: 'scale', name: 'Scale', baseFeeCents: 4900, metered: [{ metric: 'api_calls', tiers: TIERS }] });
    t.subscribe('acme');
    t.use('acme', 60_000);
    t.use('acme', 40_125);
    const invoice = t.billing.invoices.open('acme', OCTOBER);
    expect(t.linesOf('acme-2026-10')).toMatchObject([
      { tier: 1, quantity: 1_000, unitPriceMicros: 0, amountCents: 0 },
      { tier: 2, quantity: 99_000, unitPriceMicros: 245, amountCents: 2426 },
      { tier: 3, quantity: 125, unitPriceMicros: 120, amountCents: 2 },
    ]);
    expect(invoice.lines[0]).toMatchObject({ item: 'base', tier: null, amountCents: 4900 });
    expect(invoice.totalCents).toBe(4900 + 2426 + 2);
  });

  it('put a tier’s last unit in that tier, and start again from the first tier each period', () => {
    const t = setup();
    t.addPlan({ id: 'scale', name: 'Scale', baseFeeCents: 0, metered: [{ metric: 'api_calls', tiers: TIERS }] });
    t.subscribe('acme', 'bolt', 'cyan');
    t.use('acme', 1_000);
    t.use('bolt', 1_001);
    t.use('cyan', 100_000);
    t.use('cyan', 900, '2026-09-20T10:00:00.000Z');
    t.billing.openPeriod();
    expect(t.linesOf('acme-2026-10')).toMatchObject([{ tier: 1, quantity: 1_000, amountCents: 0 }]);
    expect(t.linesOf('bolt-2026-10')).toMatchObject([
      { tier: 1, quantity: 1_000 },
      { tier: 2, quantity: 1, amountCents: 0 },
    ]);
    expect(t.linesOf('cyan-2026-10')).toMatchObject([
      { tier: 1, quantity: 1_000 },
      { tier: 2, quantity: 99_000, amountCents: 2426 },
    ]);
    t.billing.invoices.open('cyan', period('2026-09'));
    expect(t.linesOf('cyan-2026-09')).toMatchObject([{ tier: 1, quantity: 900, amountCents: 0 }]);
  });

  it('leave flat prices as they were, their lines with tier null', () => {
    const t = setup();
    t.addPlan({ id: 'scale', name: 'Scale', baseFeeCents: 900, metered: [{ metric: 'api_calls', unitPriceMicros: 300 }] });
    t.subscribe('acme');
    t.use('acme', 12_345);
    t.billing.invoices.open('acme', OCTOBER);
    expect(t.linesOf('acme-2026-10')).toMatchObject([
      { item: 'api_calls', tier: null, quantity: 12_345, unitPriceMicros: 300, amountCents: 370 },
    ]);
  });

  it('refuse a tier list that is not ascending or whose last tier has a limit, and keep nothing of it', () => {
    const t = setup();
    const lists: Tier[][] = [
      [],
      [
        { upTo: 1_000, unitPriceMicros: 1 },
        { upTo: 1_000, unitPriceMicros: 1 },
        { upTo: null, unitPriceMicros: 1 },
      ],
      [
        { upTo: 5_000, unitPriceMicros: 1 },
        { upTo: 1_000, unitPriceMicros: 1 },
        { upTo: null, unitPriceMicros: 1 },
      ],
      [
        { upTo: 1_000, unitPriceMicros: 1 },
        { upTo: 5_000, unitPriceMicros: 1 },
      ],
      [
        { upTo: 1_000, unitPriceMicros: -1 },
        { upTo: null, unitPriceMicros: 1 },
      ],
    ];
    for (const tiers of lists) {
      const plan = { id: 'scale', name: 'Scale', baseFeeCents: 0, metered: [{ metric: 'api_calls', tiers }] };
      expect(code(() => t.addPlan(plan)), JSON.stringify(tiers)).toBe('invalid_input');
    }
    expect(code(() => t.plan('scale'))).toBe('not_found');
  });
});

describe('repricing', () => {
  it('recomputes the current period’s drafts at once, and leaves a finalized invoice as it was', () => {
    const t = setup();
    t.addPlan({
      id: 'scale',
      name: 'Scale',
      baseFeeCents: 4900,
      metered: [
        { metric: 'api_calls', unitPriceMicros: 300 },
        { metric: 'exports', unitPriceMicros: 1_500 },
      ],
    });
    t.subscribe('acme', 'bolt');
    t.use('acme', 100_125);
    t.use('acme', 3, '2026-10-06T09:00:00.000Z', 'exports');
    t.use('bolt', 1_001);
    t.billing.openPeriod();
    const finalized = t.billing.invoices.finalize('bolt-2026-10');
    t.reprice('scale', { metric: 'api_calls', tiers: TIERS });

    expect(t.billing.invoices.get('bolt-2026-10')).toEqual(finalized);
    expect(t.linesOf('bolt-2026-10')).toMatchObject([{ quantity: 1_001, unitPriceMicros: 300, amountCents: 30 }]);
    expect(code(() => t.billing.invoices.refresh('bolt-2026-10'))).toBe('invalid_state');

    const acme = t.billing.invoices.get('acme-2026-10');
    expect(acme.status).toBe('draft');
    expect(t.linesOf('acme-2026-10')).toMatchObject([
      { tier: 1, quantity: 1_000, amountCents: 0 },
      { tier: 2, quantity: 99_000, amountCents: 2426 },
      { tier: 3, quantity: 125, amountCents: 2 },
    ]);
    expect(t.linesOf('acme-2026-10', 'exports')).toMatchObject([{ quantity: 3, unitPriceMicros: 1_500, amountCents: 0 }]);
    expect(acme.totalCents).toBe(4900 + 2426 + 2);
    expect(t.plan('scale').metered).toMatchObject([
      { metric: 'api_calls', tiers: TIERS },
      { metric: 'exports', unitPriceMicros: 1_500 },
    ]);
  });

  it('refuses a repricing it cannot apply, and changes nothing', () => {
    const t = setup();
    t.addPlan({ id: 'scale', name: 'Scale', baseFeeCents: 4900, metered: [{ metric: 'api_calls', unitPriceMicros: 300 }] });
    t.subscribe('acme');
    t.use('acme', 2_000);
    t.billing.openPeriod();
    const before = t.billing.invoices.get('acme-2026-10');
    expect(code(() => t.reprice('pro', { metric: 'api_calls', unitPriceMicros: 1 }))).toBe('not_found');
    expect(code(() => t.reprice('scale', { metric: 'exports', unitPriceMicros: 1 }))).toBe('invalid_input');
    expect(code(() => t.reprice('scale', { metric: 'api_calls', tiers: [{ upTo: 1_000, unitPriceMicros: 1 }] }))).toBe(
      'invalid_input',
    );
    expect(t.billing.invoices.get('acme-2026-10')).toEqual(before);
    expect(t.plan('scale').metered).toEqual([{ metric: 'api_calls', unitPriceMicros: 300 }]);
    t.reprice('scale', { metric: 'api_calls', unitPriceMicros: 200 });
    expect(t.linesOf('acme-2026-10')).toMatchObject([{ tier: null, quantity: 2_000, unitPriceMicros: 200, amountCents: 40 }]);
  });
});

describe('reading tiered invoices', () => {
  it('labels each tier’s line, and reports a metric’s revenue across its tiers', () => {
    const t = setup();
    t.addPlan({
      id: 'scale',
      name: 'Scale',
      baseFeeCents: 4900,
      metered: [
        { metric: 'api_calls', tiers: TIERS },
        { metric: 'exports', unitPriceMicros: 1_500 },
      ],
    });
    t.subscribe('acme', 'bolt');
    t.use('acme', 100_125);
    t.use('bolt', 500);
    t.billing.openPeriod();
    const text = renderInvoice(t.billing.invoices.get('acme-2026-10'));
    for (const tier of [1, 2, 3]) {
      expect(text).toContain(`api_calls (tier ${String(tier)})`);
    }
    expect(text).not.toContain('exports (tier');
    t.billing.close(OCTOBER);
    expect(revenueByMetric(t.billing.invoices.list(OCTOBER))).toEqual([
      { metric: 'api_calls', quantity: 100_625, amountCents: 2428 },
      { metric: 'exports', quantity: 0, amountCents: 0 },
    ]);
  });
});
