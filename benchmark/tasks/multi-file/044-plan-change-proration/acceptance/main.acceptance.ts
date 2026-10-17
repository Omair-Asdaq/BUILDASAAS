// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { BillingError } from '../snapshot/src/errors.js';
import { BillingService } from '../snapshot/src/service.js';

// The change under test is new API; it is reached through a loose view so this file needs nothing from the
// snapshot's types.
type Loose = BillingService & {
  changePlan(subscriptionId: string, planId: string, day: string): {
    issuedOn: string;
    customerId: string;
    subscriptionId: string;
    lines: { description: string; amount: { amountMinor: number; currency: string } }[];
    total: { amountMinor: number; currency: string };
  };
  creditBalance(subscriptionId: string): { amountMinor: number; currency: string };
};

function service(): Loose {
  return new BillingService() as Loose;
}

function refusal(run: () => unknown): string {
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

const usd = (amountMinor: number): { amountMinor: number; currency: string } => ({ amountMinor, currency: 'USD' });

describe('a plan change in the middle of a period', () => {
  it('credits the unused time on the old plan and charges the rest of the period on the new one', () => {
    const billing = service();
    const { subscription } = billing.subscribe('cus_1', 'starter', '2026-03-01');
    const invoice = billing.changePlan(subscription.id, 'team', '2026-03-11');
    // 21 of the period's 31 days are left: 1200 × 21/31 = 812.9, 4900 × 21/31 = 3319.4.
    expect(invoice.issuedOn).toBe('2026-03-11');
    expect(invoice.customerId).toBe('cus_1');
    expect(invoice.subscriptionId).toBe(subscription.id);
    expect(invoice.lines).toEqual([
      { description: 'Unused time on Starter', amount: usd(-813) },
      { description: 'Remaining time on Team', amount: usd(3319) },
    ]);
    expect(invoice.total).toEqual(usd(2506));
    expect(billing.invoices('cus_1').at(-1)).toEqual(invoice);
    expect(billing.subscription(subscription.id)).toMatchObject({
      planId: 'team',
      status: 'active',
      period: { start: '2026-03-01', end: '2026-04-01' },
    });
    expect(billing.creditBalance(subscription.id)).toEqual(usd(0));
  });

  it('prorates the whole period when the change is on its first day', () => {
    const billing = service();
    const { subscription } = billing.subscribe('cus_1', 'team', '2026-04-01');
    const invoice = billing.changePlan(subscription.id, 'business', '2026-04-01');
    expect(invoice.lines.map((line) => line.amount.amountMinor)).toEqual([-4900, 9900]);
    expect(invoice.total).toEqual(usd(5000));
  });

  it('rounds each line half away from zero, as the library scales any amount', () => {
    const billing = service();
    const { subscription } = billing.subscribe('cus_1', 'pro', '2026-04-01');
    const invoice = billing.changePlan(subscription.id, 'starter', '2026-04-16');
    // 15 of 30 days: 2999 × 15/30 = 1499.5, which rounds to 1500.
    expect(invoice.lines).toEqual([
      { description: 'Unused time on Pro', amount: usd(-1500) },
      { description: 'Remaining time on Starter', amount: usd(600) },
    ]);
    expect(invoice.total).toEqual(usd(-900));
    expect(billing.creditBalance(subscription.id)).toEqual(usd(900));
  });

  it('carries a downgrade credit into renewals, never taking an invoice below zero', () => {
    const billing = service();
    const { subscription } = billing.subscribe('cus_7', 'business', '2026-03-01');
    const change = billing.changePlan(subscription.id, 'starter', '2026-03-17');
    // 15 of 31 days: 9900 × 15/31 = 4790.3, 1200 × 15/31 = 580.6.
    expect(change.lines.map((line) => line.amount.amountMinor)).toEqual([-4790, 581]);
    expect(change.total).toEqual(usd(-4209));
    expect(billing.creditBalance(subscription.id)).toEqual(usd(4209));

    const april = billing.renew(subscription.id);
    expect(april.lines).toEqual([
      { description: 'Starter (2026-04-01 to 2026-05-01)', amount: usd(1200) },
      { description: 'Account credit', amount: usd(-1200) },
    ]);
    expect(april.total).toEqual(usd(0));
    expect(billing.creditBalance(subscription.id)).toEqual(usd(3009));

    expect(billing.renew(subscription.id).total).toEqual(usd(0));
    expect(billing.renew(subscription.id).total).toEqual(usd(0));
    expect(billing.creditBalance(subscription.id)).toEqual(usd(609));

    const july = billing.renew(subscription.id);
    expect(july.lines).toEqual([
      { description: 'Starter (2026-07-01 to 2026-08-01)', amount: usd(1200) },
      { description: 'Account credit', amount: usd(-609) },
    ]);
    expect(july.total).toEqual(usd(591));
    expect(billing.creditBalance(subscription.id)).toEqual(usd(0));

    const august = billing.renew(subscription.id);
    expect(august.lines).toEqual([{ description: 'Starter (2026-08-01 to 2026-09-01)', amount: usd(1200) }]);
  });

  it('adds up the credit of several downgrades, and an upgrade neither creates nor uses it', () => {
    const billing = service();
    const { subscription } = billing.subscribe('cus_3', 'business', '2026-03-01');
    expect(billing.changePlan(subscription.id, 'team', '2026-03-11').total).toEqual(usd(-3387));
    expect(billing.changePlan(subscription.id, 'starter', '2026-03-21').total).toEqual(usd(-1313));
    expect(billing.creditBalance(subscription.id)).toEqual(usd(4700));
    const upgrade = billing.changePlan(subscription.id, 'pro', '2026-03-31');
    // 1 of 31 days: 1200/31 = 38.7, 2999/31 = 96.7.
    expect(upgrade.lines.map((line) => line.amount.amountMinor)).toEqual([-39, 97]);
    expect(billing.creditBalance(subscription.id)).toEqual(usd(4700));
    const april = billing.renew(subscription.id);
    expect(april.lines).toEqual([
      { description: 'Pro (2026-04-01 to 2026-05-01)', amount: usd(2999) },
      { description: 'Account credit', amount: usd(-2999) },
    ]);
    expect(billing.creditBalance(subscription.id)).toEqual(usd(1701));
  });

  it('keeps the renewal day and bills the new plan from the next period', () => {
    const billing = service();
    const { subscription } = billing.subscribe('cus_1', 'starter', '2026-01-31');
    billing.changePlan(subscription.id, 'team', '2026-02-10');
    const renewal = billing.renew(subscription.id);
    expect(renewal.issuedOn).toBe('2026-02-28');
    expect(renewal.lines).toEqual([{ description: 'Team (2026-02-28 to 2026-03-31)', amount: usd(4900) }]);
    expect(billing.subscription(subscription.id).anchorDay).toBe(31);
  });

  it('records the change before the invoice it issued', () => {
    const billing = service();
    const { subscription } = billing.subscribe('cus_1', 'starter', '2026-03-01');
    const invoice = billing.changePlan(subscription.id, 'team', '2026-03-11');
    const events = billing.events.forSubscription(subscription.id);
    expect(events.map((event) => event.type)).toEqual(['subscribed', 'invoiced', 'plan_changed', 'invoiced']);
    expect(events[2]).toEqual({
      type: 'plan_changed',
      subscriptionId: subscription.id,
      from: 'starter',
      to: 'team',
      on: '2026-03-11',
    });
    expect(events[3]).toMatchObject({ type: 'invoiced', invoiceId: (invoice as unknown as { id: string }).id });
  });

  it('counts the subscription under its new plan in the revenue report', () => {
    const billing = service();
    const { subscription } = billing.subscribe('cus_1', 'starter', '2026-03-01');
    billing.subscribe('cus_2', 'team', '2026-03-02');
    billing.changePlan(subscription.id, 'team', '2026-03-11');
    expect(billing.revenue('USD').byPlan).toEqual([
      { planId: 'team', subscriptions: 2, monthly: usd(9800) },
    ]);
  });
});

describe('a refused plan change', () => {
  function unchanged(billing: Loose, subscriptionId: string, run: () => unknown): string {
    const before = {
      subscription: billing.subscription(subscriptionId),
      invoices: billing.invoices('cus_1').length,
      events: billing.events.all().length,
      credit: billing.creditBalance(subscriptionId),
    };
    const code = refusal(run);
    expect(billing.subscription(subscriptionId)).toEqual(before.subscription);
    expect(billing.invoices('cus_1')).toHaveLength(before.invoices);
    expect(billing.events.all()).toHaveLength(before.events);
    expect(billing.creditBalance(subscriptionId)).toEqual(before.credit);
    return code;
  }

  it('names why, and changes nothing', () => {
    const billing = service();
    const { subscription } = billing.subscribe('cus_1', 'pro', '2026-03-01');
    billing.changePlan(subscription.id, 'starter', '2026-03-16');
    const id = subscription.id;
    expect(unchanged(billing, id, () => billing.changePlan(id, 'starter', '2026-03-20'))).toBe('same_plan');
    expect(unchanged(billing, id, () => billing.changePlan(id, 'starter-eur', '2026-03-20'))).toBe('currency_mismatch');
    expect(unchanged(billing, id, () => billing.changePlan(id, 'team-annual', '2026-03-20'))).toBe('interval_mismatch');
    expect(unchanged(billing, id, () => billing.changePlan(id, 'team', '2026-02-28'))).toBe('outside_period');
    expect(unchanged(billing, id, () => billing.changePlan(id, 'team', '2026-04-01'))).toBe('outside_period');
    expect(unchanged(billing, id, () => billing.changePlan(id, 'team', '2026-05-10'))).toBe('outside_period');
    expect(unchanged(billing, id, () => billing.changePlan(id, 'enterprise', '2026-03-20'))).toBe('unknown_plan');
    expect(unchanged(billing, id, () => billing.changePlan(id, 'team', '2026-03-32'))).toBe('invalid_day');
    expect(refusal(() => billing.changePlan('sub_404', 'team', '2026-03-20'))).toBe('unknown_subscription');
  });

  it('refuses a canceled subscription', () => {
    const billing = service();
    const { subscription } = billing.subscribe('cus_1', 'team', '2026-03-01');
    billing.cancel(subscription.id, '2026-03-05');
    expect(unchanged(billing, subscription.id, () => billing.changePlan(subscription.id, 'business', '2026-03-10'))).toBe(
      'subscription_canceled',
    );
  });

  it('allows a change only within the current period, which moves on renewal', () => {
    const billing = service();
    const { subscription } = billing.subscribe('cus_1', 'starter', '2026-03-01');
    billing.renew(subscription.id);
    expect(refusal(() => billing.changePlan(subscription.id, 'team', '2026-03-20'))).toBe('outside_period');
    expect(billing.changePlan(subscription.id, 'team', '2026-04-16').lines.map((line) => line.amount.amountMinor)).toEqual([
      -600, 2450,
    ]);
  });
});

describe('what already held still holds', () => {
  it('bills, renews and cancels as before', () => {
    const billing = service();
    const { subscription, invoice } = billing.subscribe('cus_1', 'starter', '2026-01-31');
    expect(invoice.total).toEqual(usd(1200));
    expect(billing.renew(subscription.id).lines).toEqual([
      { description: 'Starter (2026-02-28 to 2026-03-31)', amount: usd(1200) },
    ]);
    billing.cancel(subscription.id, '2026-03-01');
    expect(refusal(() => billing.renew(subscription.id))).toBe('subscription_canceled');
  });

  it('reports revenue as before', () => {
    const billing = service();
    billing.subscribe('cus_1', 'team-annual', '2026-03-07');
    billing.subscribe('cus_2', 'team', '2026-03-07');
    expect(billing.revenue('USD').total).toEqual(usd(8983));
  });
});
