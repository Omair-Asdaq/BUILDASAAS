import { KitchenError } from './errors.js';

export type Dimension = 'mass' | 'volume' | 'count' | 'unmeasured';

export interface UnitInfo {
  dimension: Dimension;
  /** How many grams, millilitres or pieces one of the unit is; 0 for what is not measured. */
  factor: number;
}

/** Every unit (README, "Quantities"). Cups and spoons are the US ones. */
export const UNITS = {
  g: { dimension: 'mass', factor: 1 },
  kg: { dimension: 'mass', factor: 1000 },
  oz: { dimension: 'mass', factor: 28.349523125 },
  lb: { dimension: 'mass', factor: 453.59237 },
  ml: { dimension: 'volume', factor: 1 },
  l: { dimension: 'volume', factor: 1000 },
  tsp: { dimension: 'volume', factor: 4.92892159375 },
  tbsp: { dimension: 'volume', factor: 14.78676478125 },
  cup: { dimension: 'volume', factor: 236.5882365 },
  piece: { dimension: 'count', factor: 1 },
  pinch: { dimension: 'unmeasured', factor: 0 },
  'to taste': { dimension: 'unmeasured', factor: 0 },
} as const satisfies Record<string, UnitInfo>;

export type Unit = keyof typeof UNITS;

/** The unit a shopping list adds each dimension up in (README, "Shopping lists"). */
export const LIST_UNIT: Readonly<Record<'mass' | 'volume' | 'count', Unit>> = { mass: 'g', volume: 'ml', count: 'piece' };

export function isUnit(value: unknown): value is Unit {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(UNITS, value);
}

export function dimensionOf(unit: Unit): Dimension {
  return UNITS[unit].dimension;
}

/** An amount in another unit of the same dimension; `invalid_input` across dimensions, or for what is not measured. */
export function convert(amount: number, from: Unit, to: Unit): number {
  const source = UNITS[from];
  const target = UNITS[to];
  if (source.dimension !== target.dimension || source.dimension === 'unmeasured') {
    throw new KitchenError('invalid_input', `cannot convert ${from} to ${to}`);
  }
  return (amount * source.factor) / target.factor;
}
