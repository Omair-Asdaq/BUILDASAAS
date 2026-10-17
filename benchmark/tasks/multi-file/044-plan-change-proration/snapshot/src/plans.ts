import type { Interval } from './calendar.js';
import { BillingError } from './errors.js';
import { money, type Money } from './money.js';

export interface Plan {
  readonly id: string;
  readonly name: string;
  /** The price of one period of `interval`. */
  readonly price: Money;
  readonly interval: Interval;
}

export const DEFAULT_PLANS: readonly Plan[] = [
  { id: 'starter', name: 'Starter', price: money(1200, 'USD'), interval: 'month' },
  { id: 'pro', name: 'Pro', price: money(2999, 'USD'), interval: 'month' },
  { id: 'team', name: 'Team', price: money(4900, 'USD'), interval: 'month' },
  { id: 'business', name: 'Business', price: money(9900, 'USD'), interval: 'month' },
  { id: 'team-annual', name: 'Team (annual)', price: money(49000, 'USD'), interval: 'year' },
  { id: 'starter-eur', name: 'Starter (EUR)', price: money(1100, 'EUR'), interval: 'month' },
];

export class PlanCatalog {
  private readonly plans = new Map<string, Plan>();

  constructor(plans: readonly Plan[] = DEFAULT_PLANS) {
    for (const plan of plans) {
      if (this.plans.has(plan.id)) {
        throw new Error(`the catalogue lists plan '${plan.id}' twice`);
      }
      if (plan.price.amountMinor < 0) {
        throw new BillingError('invalid_amount', `plan '${plan.id}' has a negative price`);
      }
      this.plans.set(plan.id, plan);
    }
  }

  get(id: string): Plan {
    const plan = this.plans.get(id);
    if (plan === undefined) {
      throw new BillingError('unknown_plan', `there is no plan '${id}'`);
    }
    return plan;
  }

  list(): Plan[] {
    return [...this.plans.values()];
  }
}
