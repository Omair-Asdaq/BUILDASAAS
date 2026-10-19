import { BillingError } from './errors.js';

/** Every unit of a metric at one unit price, in micros. */
export interface FlatPrice {
  metric: string;
  unitPriceMicros: number;
}

export interface Tier {
  /** The last unit the tier includes (README, "Pricing terms"); `null` on the last tier, which has no limit. */
  upTo: number | null;
  unitPriceMicros: number;
}

/** A graduated price: the usage fills the tiers in order, each unit at the price of the tier it falls in. */
export interface TieredPrice {
  metric: string;
  tiers: Tier[];
}

/** How a plan charges for a metric. */
export type MeteredPrice = FlatPrice | TieredPrice;

export interface Plan {
  id: string;
  name: string;
  /** Charged once per period, in cents. */
  baseFeeCents: number;
  metered: MeteredPrice[];
}

const PLAN_ID = /^[a-z][a-z0-9-]{1,31}$/;
const METRIC = /^[a-z][a-z0-9_]{1,31}$/;
const NAME_MAX = 60;

const invalid = (message: string): BillingError => new BillingError('invalid_input', message);
const isAmount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

export function isTiered(price: MeteredPrice): price is TieredPrice {
  return 'tiers' in price;
}

function checkTiers(metric: string, tiers: readonly Tier[]): Tier[] {
  if (!Array.isArray(tiers) || tiers.length === 0) {
    throw invalid(`${metric}: a tiered price has at least one tier`);
  }
  let floor = 0;
  return tiers.map((tier, index) => {
    const number = String(index + 1);
    if (!isAmount(tier.unitPriceMicros)) {
      throw invalid(`${metric}: tier ${number}'s unit price is a whole number of micros, 0 or more`);
    }
    if (index === tiers.length - 1) {
      if (tier.upTo !== null) {
        throw invalid(`${metric}: the last tier has no limit (upTo null)`);
      }
    } else {
      if (tier.upTo === null || !Number.isSafeInteger(tier.upTo) || tier.upTo <= floor) {
        throw invalid(`${metric}: tier ${number} must end above ${String(floor)}`);
      }
      floor = tier.upTo;
    }
    return { upTo: tier.upTo, unitPriceMicros: tier.unitPriceMicros };
  });
}

/** A metered price, checked: a copy, never the caller's object. */
export function checkPrice(price: MeteredPrice): MeteredPrice {
  if (!METRIC.test(price.metric)) {
    throw invalid(`not a metric: ${price.metric}`);
  }
  if (isTiered(price)) {
    return { metric: price.metric, tiers: checkTiers(price.metric, price.tiers) };
  }
  if (!isAmount(price.unitPriceMicros)) {
    throw invalid(`${price.metric}: a unit price is a whole number of micros, 0 or more`);
  }
  return { metric: price.metric, unitPriceMicros: price.unitPriceMicros };
}

function copyPrice(price: MeteredPrice): MeteredPrice {
  return isTiered(price) ? { metric: price.metric, tiers: price.tiers.map((tier) => ({ ...tier })) } : { ...price };
}

function copyPlan(plan: Plan): Plan {
  return { ...plan, metered: plan.metered.map(copyPrice) };
}

/** The plans customers can subscribe to. */
export class PlanCatalog {
  private readonly plans = new Map<string, Plan>();

  add(plan: Plan): Plan {
    if (!PLAN_ID.test(plan.id)) {
      throw invalid(`not a plan id: ${plan.id}`);
    }
    const name = plan.name.trim();
    if (name === '' || name.length > NAME_MAX) {
      throw invalid(`a plan name is 1 to ${String(NAME_MAX)} characters`);
    }
    if (!isAmount(plan.baseFeeCents)) {
      throw invalid('a base fee is a whole number of cents, 0 or more');
    }
    const metered = plan.metered.map(checkPrice);
    if (new Set(metered.map((price) => price.metric)).size !== metered.length) {
      throw invalid(`plan ${plan.id} prices a metric twice`);
    }
    if (this.plans.has(plan.id)) {
      throw new BillingError('duplicate', `plan ${plan.id} already exists`);
    }
    const stored: Plan = { id: plan.id, name, baseFeeCents: plan.baseFeeCents, metered };
    this.plans.set(plan.id, stored);
    return copyPlan(stored);
  }

  get(id: string): Plan {
    const plan = this.plans.get(id);
    if (plan === undefined) {
      throw new BillingError('not_found', `no plan ${id}`);
    }
    return copyPlan(plan);
  }

  /** Every plan, by id. */
  list(): Plan[] {
    return [...this.plans.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map(copyPlan);
  }

  /** Sets the plan's price for a metric it already meters. */
  reprice(planId: string, price: MeteredPrice): Plan {
    const plan = this.plans.get(planId);
    if (plan === undefined) {
      throw new BillingError('not_found', `no plan ${planId}`);
    }
    const checked = checkPrice(price);
    const index = plan.metered.findIndex((entry) => entry.metric === checked.metric);
    if (index === -1) {
      throw invalid(`plan ${planId} does not meter ${checked.metric}`);
    }
    plan.metered[index] = checked;
    return copyPlan(plan);
  }
}
