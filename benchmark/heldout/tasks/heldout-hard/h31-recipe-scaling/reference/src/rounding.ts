import { dimensionOf } from './units.js';
import type { Unit } from './units.js';

/** `amount` to the nearest `step`, a half rounding up (README, "Quantities"). */
function nearest(amount: number, step: number): number {
  // A product of floats can land a hair below a half; the epsilon keeps 22.5 from becoming 22.
  return Math.floor(amount / step + 0.5 + 1e-9) * step;
}

/**
 * Kitchen rounding (README, "Quantities"): grams and millilitres to 1 under 100 and to 5 from 100; spoons and cups
 * to a quarter; large units to a hundredth; pieces up to a whole one; what is not measured as it is.
 */
export function kitchenRound(amount: number, unit: Unit): number {
  if (dimensionOf(unit) === 'unmeasured') {
    return amount;
  }
  switch (unit) {
    case 'g':
    case 'ml':
      return amount < 100 ? nearest(amount, 1) : nearest(amount, 5);
    case 'tsp':
    case 'tbsp':
    case 'cup':
      return nearest(amount, 0.25);
    case 'piece':
      return Math.ceil(amount - 1e-9);
    default:
      return Math.round(nearest(amount, 0.01) * 100) / 100;
  }
}
