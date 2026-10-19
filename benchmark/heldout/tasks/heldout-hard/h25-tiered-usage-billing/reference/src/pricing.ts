import { microsToCents } from './money.js';
import { isTiered } from './plans.js';
import type { MeteredPrice } from './plans.js';

/** One charge for a metric: so many units at a unit price, rounded to cents on its own (README, "Money"). */
export interface Charge {
  metric: string;
  /** The tier charged, counting from 1; `null` for a flat price. */
  tier: number | null;
  quantity: number;
  unitPriceMicros: number;
  amountCents: number;
}

function chargeAt(metric: string, tier: number | null, quantity: number, unitPriceMicros: number): Charge {
  return { metric, tier, quantity, unitPriceMicros, amountCents: microsToCents(quantity * unitPriceMicros) };
}

/**
 * What a period's usage of a metric costs at a price. A flat price is one charge. A tiered price is graduated
 * (README, "Pricing terms"): the usage fills the tiers in order, a tier's limit being the last unit it includes,
 * and each tier the usage reaches is a charge of its own, rounded on its own.
 */
export function charge(price: MeteredPrice, quantity: number): Charge[] {
  if (!isTiered(price)) {
    return [chargeAt(price.metric, null, quantity, price.unitPriceMicros)];
  }
  const charges: Charge[] = [];
  let below = 0;
  for (const [index, tier] of price.tiers.entries()) {
    if (quantity <= below) {
      break;
    }
    const inTier = (tier.upTo === null ? quantity : Math.min(quantity, tier.upTo)) - below;
    charges.push(chargeAt(price.metric, index + 1, inTier, tier.unitPriceMicros));
    if (tier.upTo === null) {
      break;
    }
    below = tier.upTo;
  }
  return charges;
}
