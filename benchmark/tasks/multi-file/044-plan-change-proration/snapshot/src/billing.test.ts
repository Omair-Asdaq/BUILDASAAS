import { describe, expect, it } from 'vitest';

import { addMonths, daysBetween } from './calendar.js';
import { BillingError } from './errors.js';
import { renderInvoice } from './invoice.js';
import { add, format, money, scale } from './money.js';
import { BillingService } from './service.js';
import { renderStatement } from './statement.js';

/** The code of the `BillingError` that `run` throws. */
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

describe('money', () => {
  it('scales an amount and rounds half away from zero', () => {
    expect(scale(money(2999, 'USD'), 15, 30).amountMinor).toBe(1500);
    expect(scale(money(-2999, 'USD'), 15, 30).amountMinor).toBe(-1500);
    expect(scale(money(1200, 'USD'), 21, 31).amountMinor).toBe(813);
    expect(scale(money(1200, 'USD'), 0, 31).amountMinor).toBe(0);
  });

  it('never mixes currencies', () => {
    expect(refusal(() => add(money(100, 'USD'), money(100, 'EUR')))).toBe('currency_mismatch');
  });

  it('refuses a fraction of a minor unit', () => {
    expect(refusal(() => money(10.5, 'USD'))).toBe('invalid_amount');
  });

  it('formats with two decimals and the currency', () => {
    expect(format(money(123456, 'USD'))).toBe('1234.56 USD');
    expect(format(money(-5, 'EUR'))).toBe('-0.05 EUR');
  });
});

describe('calendar', () => {
  it('keeps the renewal day, ending a shorter month on its last day', () => {
    expect(addMonths('2026-01-31', 1, 31)).toBe('2026-02-28');
    expect(addMonths('2026-02-28', 1, 31)).toBe('2026-03-31');
    expect(addMonths('2028-01-31', 1, 31)).toBe('2028-02-29');
    expect(addMonths('2026-11-15', 2, 15)).toBe('2027-01-15');
  });

  it('counts the days between two days', () => {
    expect(daysBetween('2026-03-01', '2026-04-01')).toBe(31);
    expect(daysBetween('2026-02-01', '2026-03-01')).toBe(28);
  });

  it('refuses a day that is not on the calendar', () => {
    expect(refusal(() => daysBetween('2026-02-30', '2026-03-01'))).toBe('invalid_day');
  });
});

describe('subscriptions', () => {
  it('bills the first period on the day it starts', () => {
    const service = new BillingService();
    const { subscription, invoice } = service.subscribe('cus_1', 'team', '2026-03-10');
    expect(subscription.period).toEqual({ start: '2026-03-10', end: '2026-04-10' });
    expect(invoice.issuedOn).toBe('2026-03-10');
    expect(invoice.lines).toEqual([
      { description: 'Team (2026-03-10 to 2026-04-10)', amount: { amountMinor: 4900, currency: 'USD' } },
    ]);
    expect(invoice.total).toEqual({ amountMinor: 4900, currency: 'USD' });
  });

  it('renews into the next period, keeping the renewal day', () => {
    const service = new BillingService();
    const { subscription } = service.subscribe('cus_1', 'starter', '2026-01-31');
    const february = service.renew(subscription.id);
    expect(february.issuedOn).toBe('2026-02-28');
    expect(february.lines[0]?.description).toBe('Starter (2026-02-28 to 2026-03-31)');
    const march = service.renew(subscription.id);
    expect(march.issuedOn).toBe('2026-03-31');
    expect(service.subscription(subscription.id).period).toEqual({ start: '2026-03-31', end: '2026-04-30' });
    expect(service.invoices('cus_1').map((invoice) => invoice.issuedOn)).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ]);
  });

  it('bills a yearly plan for a year', () => {
    const service = new BillingService();
    const { subscription, invoice } = service.subscribe('cus_2', 'team-annual', '2026-02-15');
    expect(subscription.period).toEqual({ start: '2026-02-15', end: '2027-02-15' });
    expect(invoice.total.amountMinor).toBe(49000);
  });

  it('does not renew a canceled subscription', () => {
    const service = new BillingService();
    const { subscription } = service.subscribe('cus_1', 'pro', '2026-05-01');
    service.cancel(subscription.id, '2026-05-20');
    expect(service.subscription(subscription.id)).toMatchObject({ status: 'canceled', canceledOn: '2026-05-20' });
    expect(refusal(() => service.renew(subscription.id))).toBe('subscription_canceled');
    expect(service.invoices('cus_1')).toHaveLength(1);
  });

  it('refuses an unknown plan, an unknown subscription and a malformed day', () => {
    const service = new BillingService();
    expect(refusal(() => service.subscribe('cus_1', 'enterprise', '2026-05-01'))).toBe('unknown_plan');
    expect(refusal(() => service.renew('sub_404'))).toBe('unknown_subscription');
    expect(refusal(() => service.subscribe('cus_1', 'pro', '2026-13-01'))).toBe('invalid_day');
    expect(service.events.all()).toEqual([]);
  });

  it('records what happened, in order', () => {
    const service = new BillingService();
    const { subscription } = service.subscribe('cus_1', 'starter', '2026-03-01');
    service.renew(subscription.id);
    service.cancel(subscription.id, '2026-04-02');
    expect(service.events.forSubscription(subscription.id).map((event) => event.type)).toEqual([
      'subscribed',
      'invoiced',
      'renewed',
      'invoiced',
      'canceled',
    ]);
    expect(service.events.ofType('invoiced').map((event) => event.invoiceId)).toEqual(['inv_1', 'inv_2']);
  });

  it('renders an invoice with the total last', () => {
    const service = new BillingService();
    const { invoice } = service.subscribe('cus_9', 'pro', '2026-06-01');
    expect(renderInvoice(invoice)).toBe(
      [
        'Invoice inv_1 for cus_9, 2026-06-01',
        'Pro (2026-06-01 to 2026-07-01)  29.99 USD',
        'Total                           29.99 USD',
      ].join('\n'),
    );
  });

  it('states the invoices of a customer with a running balance', () => {
    const service = new BillingService();
    const { subscription } = service.subscribe('cus_1', 'starter', '2026-03-01');
    service.renew(subscription.id);
    service.subscribe('cus_1', 'starter-eur', '2026-03-02');
    const statement = service.statement('cus_1', 'USD');
    expect(statement.rows.map((row) => [row.invoiceId, row.balance.amountMinor])).toEqual([
      ['inv_1', 1200],
      ['inv_2', 2400],
    ]);
    expect(statement.total).toEqual({ amountMinor: 2400, currency: 'USD' });
    expect(renderStatement(statement).split('\n').at(-1)).toBe('Balance: 24.00 USD');
  });

  it('reports monthly recurring revenue per plan, leaving out canceled subscriptions', () => {
    const service = new BillingService();
    service.subscribe('cus_1', 'team', '2026-03-01');
    service.subscribe('cus_2', 'team', '2026-03-05');
    service.subscribe('cus_3', 'team-annual', '2026-03-07');
    const { subscription } = service.subscribe('cus_4', 'business', '2026-03-09');
    service.subscribe('cus_5', 'starter-eur', '2026-03-09');
    service.cancel(subscription.id, '2026-03-20');
    const report = service.revenue('USD');
    expect(report.byPlan).toEqual([
      { planId: 'team', subscriptions: 2, monthly: { amountMinor: 9800, currency: 'USD' } },
      { planId: 'team-annual', subscriptions: 1, monthly: { amountMinor: 4083, currency: 'USD' } },
    ]);
    expect(report.total.amountMinor).toBe(13883);
  });
});
