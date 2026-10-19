import { microsToCents } from './money.js';
import type { MeteredPrice } from './plans.js';

/** One charge for a metric: so many units at a unit price, rounded to cents on its own (README, "Money"). */
export interface Charge {
  metric: string;
  quantity: number;
  unitPriceMicros: number;
  amountCents: number;
}

function chargeAt(metric: string, quantity: number, unitPriceMicros: number): Charge {
  return { metric, quantity, unitPriceMicros, amountCents: microsToCents(quantity * unitPriceMicros) };
}

/** What a period's usage of a metric costs at a price. A flat price is one charge. */
export function charge(price: MeteredPrice, quantity: number): Charge[] {
  return [chargeAt(price.metric, quantity, price.unitPriceMicros)];
}
