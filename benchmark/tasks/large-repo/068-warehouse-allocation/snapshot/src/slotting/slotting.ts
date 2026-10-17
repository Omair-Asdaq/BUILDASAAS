import type { Inventory } from '../inventory/inventory.js';
import { compareDates } from '../util/dates.js';

export type VelocityClass = 'A' | 'B' | 'C';

/** Picks and eaches picked per SKU between two dates (inclusive). */
export function pickVelocity(inventory: Inventory, from: string, to: string): Map<string, { picks: number; units: number }> {
  const out = new Map<string, { picks: number; units: number }>();
  for (const movement of inventory.ledger.all()) {
    if (movement.kind !== 'pick' || compareDates(movement.date, from) < 0 || compareDates(movement.date, to) > 0) {
      continue;
    }
    const entry = out.get(movement.sku) ?? { picks: 0, units: 0 };
    entry.picks += 1;
    entry.units += movement.quantity;
    out.set(movement.sku, entry);
  }
  return out;
}

/** ABC by picks: the SKUs making the first 80% of picks are A, the next 15% B, the rest C. */
export function abcClasses(velocity: ReadonlyMap<string, { picks: number }>): Map<string, VelocityClass> {
  const ranked = [...velocity].sort(([a, x], [b, y]) => y.picks - x.picks || (a < b ? -1 : 1));
  const total = ranked.reduce((sum, [, entry]) => sum + entry.picks, 0);
  const out = new Map<string, VelocityClass>();
  let running = 0;
  for (const [sku, entry] of ranked) {
    const share = total === 0 ? 1 : running / total;
    out.set(sku, share < 0.8 ? 'A' : share < 0.95 ? 'B' : 'C');
    running += entry.picks;
  }
  return out;
}

export interface SlotAdvice {
  readonly sku: string;
  readonly velocity: VelocityClass;
  readonly current: readonly string[];
  /** The pick face the SKU should have, nearest the start of the walk for the busiest SKUs. */
  readonly suggested: string | null;
}

/** Busiest SKUs to the pick faces earliest in the walk. */
export function slottingPlan(inventory: Inventory, warehouse: string, from: string, to: string): SlotAdvice[] {
  const velocity = pickVelocity(inventory, from, to);
  const classes = abcClasses(velocity);
  const faces = inventory.locationsIn(warehouse, ['pick-face']).filter((location) => !location.blocked);
  const ranked = [...velocity].sort(([a, x], [b, y]) => y.picks - x.picks || (a < b ? -1 : 1)).map(([sku]) => sku);
  return ranked.map((sku, index) => ({
    sku,
    velocity: classes.get(sku) ?? 'C',
    current: faces.filter((face) => inventory.stock.list({ sku, location: face.code }).length > 0).map((face) => face.code),
    suggested: faces[index]?.code ?? null,
  }));
}
