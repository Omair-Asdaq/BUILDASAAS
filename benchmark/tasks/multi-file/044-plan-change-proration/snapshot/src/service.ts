import { assertDay } from './calendar.js';
import { BillingError } from './errors.js';
import { EventLog } from './events.js';
import { buildInvoice, periodLine, type Invoice, type InvoiceLine } from './invoice.js';
import { PlanCatalog } from './plans.js';
import { monthlyRecurringRevenue, type RevenueReport } from './report.js';
import { statementFor, type Statement } from './statement.js';
import { BillingStore } from './store.js';
import { cancelSubscription, renewSubscription, startSubscription, type Subscription } from './subscription.js';

export interface BillingServiceOptions {
  readonly catalog?: PlanCatalog;
  readonly store?: BillingStore;
  readonly events?: EventLog;
}

/**
 * The one entry point that changes anything: subscriptions, invoices and the event log are written here
 * and nowhere else. Every operation either completes or throws a `BillingError` having changed nothing.
 */
export class BillingService {
  readonly catalog: PlanCatalog;
  readonly store: BillingStore;
  readonly events: EventLog;

  constructor(options: BillingServiceOptions = {}) {
    this.catalog = options.catalog ?? new PlanCatalog();
    this.store = options.store ?? new BillingStore();
    this.events = options.events ?? new EventLog();
  }

  /** Starts a subscription on `day` and bills its first period on that day. */
  subscribe(customerId: string, planId: string, day: string): { subscription: Subscription; invoice: Invoice } {
    if (customerId.trim() === '') {
      throw new BillingError('invalid_customer', 'a subscription needs a customer id');
    }
    assertDay(day);
    const plan = this.catalog.get(planId);
    const subscription = startSubscription(this.store.nextId('sub'), customerId, plan, day);
    this.store.saveSubscription(subscription);
    this.events.record({ type: 'subscribed', subscriptionId: subscription.id, planId: plan.id, on: day });
    const invoice = this.issue(subscription, day, [periodLine(plan, subscription.period)]);
    return { subscription, invoice };
  }

  /** Moves a subscription into its next period and bills that period, dated the day it starts. */
  renew(subscriptionId: string): Invoice {
    const current = this.store.subscription(subscriptionId);
    const plan = this.catalog.get(current.planId);
    const renewed = renewSubscription(current, plan);
    this.store.saveSubscription(renewed);
    this.events.record({ type: 'renewed', subscriptionId, planId: plan.id, on: renewed.period.start });
    return this.issue(renewed, renewed.period.start, [periodLine(plan, renewed.period)]);
  }

  /** Cancels on `day`: the subscription is not renewed again, and the period already billed is not refunded. */
  cancel(subscriptionId: string, day: string): Subscription {
    assertDay(day);
    const canceled = cancelSubscription(this.store.subscription(subscriptionId), day);
    this.store.saveSubscription(canceled);
    this.events.record({ type: 'canceled', subscriptionId, on: day });
    return canceled;
  }

  subscription(subscriptionId: string): Subscription {
    return this.store.subscription(subscriptionId);
  }

  invoices(customerId: string): Invoice[] {
    return this.store.invoicesOf(customerId);
  }

  revenue(currency: string): RevenueReport {
    return monthlyRecurringRevenue(this.store.allSubscriptions(), this.catalog, currency);
  }

  statement(customerId: string, currency: string): Statement {
    return statementFor(customerId, this.store.invoicesOf(customerId), currency);
  }

  private issue(subscription: Subscription, day: string, lines: readonly InvoiceLine[]): Invoice {
    const plan = this.catalog.get(subscription.planId);
    const invoice = buildInvoice(
      {
        id: this.store.nextId('inv'),
        customerId: subscription.customerId,
        subscriptionId: subscription.id,
        issuedOn: day,
        lines,
      },
      plan.price.currency,
    );
    this.store.addInvoice(invoice);
    this.events.record({ type: 'invoiced', subscriptionId: subscription.id, invoiceId: invoice.id, on: day });
    return invoice;
  }
}
