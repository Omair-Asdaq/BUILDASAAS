import { BillingError } from './errors.js';
import type { PlanCatalog } from './plans.js';

export interface Subscription {
  customerId: string;
  planId: string;
  /** The first day billed, an ISO date. */
  since: string;
}

const CUSTOMER = /^[a-z][a-z0-9-]{1,31}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Which plan each customer is on: at most one subscription per customer. */
export class SubscriptionBook {
  private readonly subscriptions = new Map<string, Subscription>();

  constructor(private readonly catalog: PlanCatalog) {}

  subscribe(customerId: string, planId: string, since: string): Subscription {
    if (!CUSTOMER.test(customerId)) {
      throw new BillingError('invalid_input', `not a customer id: ${customerId}`);
    }
    if (!DAY.test(since) || Number.isNaN(Date.parse(since))) {
      throw new BillingError('invalid_input', `not a day: ${since}`);
    }
    this.catalog.get(planId);
    if (this.subscriptions.has(customerId)) {
      throw new BillingError('duplicate', `${customerId} already has a subscription`);
    }
    const subscription: Subscription = { customerId, planId, since };
    this.subscriptions.set(customerId, subscription);
    return { ...subscription };
  }

  get(customerId: string): Subscription {
    const subscription = this.subscriptions.get(customerId);
    if (subscription === undefined) {
      throw new BillingError('not_found', `${customerId} has no subscription`);
    }
    return { ...subscription };
  }

  /** Every subscription, by customer. */
  all(): Subscription[] {
    return [...this.subscriptions.values()]
      .sort((a, b) => (a.customerId < b.customerId ? -1 : 1))
      .map((subscription) => ({ ...subscription }));
  }
}
