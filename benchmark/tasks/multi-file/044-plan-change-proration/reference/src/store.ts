import { BillingError } from './errors.js';
import type { Invoice } from './invoice.js';
import type { Money } from './money.js';
import type { Subscription } from './subscription.js';

/** The service's state. Ids are sequential per kind: `sub_1`, `sub_2`, `inv_1`, ... */
export class BillingStore {
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly invoices: Invoice[] = [];
  private readonly counters = new Map<string, number>();
  private readonly credits = new Map<string, Money>();

  nextId(kind: 'sub' | 'inv'): string {
    const next = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, next);
    return `${kind}_${String(next)}`;
  }

  saveSubscription(subscription: Subscription): void {
    this.subscriptions.set(subscription.id, subscription);
  }

  subscription(id: string): Subscription {
    const subscription = this.subscriptions.get(id);
    if (subscription === undefined) {
      throw new BillingError('unknown_subscription', `there is no subscription '${id}'`);
    }
    return subscription;
  }

  allSubscriptions(): Subscription[] {
    return [...this.subscriptions.values()];
  }

  subscriptionsOf(customerId: string): Subscription[] {
    return this.allSubscriptions().filter((subscription) => subscription.customerId === customerId);
  }

  addInvoice(invoice: Invoice): void {
    this.invoices.push(invoice);
  }

  /** A customer's invoices, in the order they were issued. */
  invoicesOf(customerId: string): Invoice[] {
    return this.invoices.filter((invoice) => invoice.customerId === customerId);
  }

  invoicesForSubscription(subscriptionId: string): Invoice[] {
    return this.invoices.filter((invoice) => invoice.subscriptionId === subscriptionId);
  }

  /** The credit a subscription holds, or `undefined` when it has never held any. */
  credit(subscriptionId: string): Money | undefined {
    return this.credits.get(subscriptionId);
  }

  setCredit(subscriptionId: string, amount: Money): void {
    this.credits.set(subscriptionId, amount);
  }
}
