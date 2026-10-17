import { StockError } from '../errors.js';
import type { Inventory } from '../inventory/inventory.js';
import type { Movement } from '../inventory/ledger.js';
import { compareDates } from '../util/dates.js';

export interface ReplenishTask {
  readonly sku: string;
  readonly lot: string;
  readonly from: string;
  readonly to: string;
  readonly quantity: number;
}

/** Keeps a pick face between `min` and `max` eaches of a SKU. */
export function setLevels(inventory: Inventory, location: string, sku: string, min: number, max: number): void {
  const place = inventory.location(location);
  inventory.sku(sku);
  if (place.kind !== 'pick-face') {
    throw new StockError('invalid_input', `${location} is not a pick face`);
  }
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max <= min) {
    throw new StockError('invalid_input', `levels need 0 <= min < max, not ${min} and ${max}`);
  }
  if (place.capacity > 0 && max > place.capacity) {
    throw new StockError('capacity_exceeded', `${location} holds at most ${place.capacity} eaches`);
  }
  inventory.replenishment.set(location, { sku, min, max });
}

/**
 * Moves that bring every pick face at or below its minimum back up to its maximum, from reserve and bulk
 * locations of the same warehouse: oldest lots first, then walk order.
 */
export function replenishmentTasks(inventory: Inventory): ReplenishTask[] {
  const tasks: ReplenishTask[] = [];
  for (const [code, level] of [...inventory.replenishment].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const face = inventory.location(code);
    const onHand = inventory.stock.list({ sku: level.sku, location: code }).reduce((total, balance) => total + balance.quantity, 0);
    if (onHand > level.min || face.blocked) {
      continue;
    }
    let needed = level.max - onHand;
    const sources = inventory
      .locationsIn(face.warehouse, ['reserve', 'bulk'])
      .filter((location) => !location.blocked)
      .flatMap((location) => inventory.stock.list({ sku: level.sku, location: location.code }).map((balance) => ({ location, balance, lot: inventory.lots.get(level.sku, balance.lot) })))
      .filter((source) => !source.lot.held)
      .sort((a, b) => compareDates(a.lot.receivedAt, b.lot.receivedAt) || (a.lot.code < b.lot.code ? -1 : a.lot.code > b.lot.code ? 1 : 0) || a.location.sequence - b.location.sequence);
    for (const source of sources) {
      if (needed <= 0) {
        break;
      }
      const free = source.balance.quantity - inventory.reservations.reserved(source.location.code, level.sku, source.balance.lot);
      const take = Math.min(free, needed);
      if (take > 0) {
        tasks.push({ sku: level.sku, lot: source.balance.lot, from: source.location.code, to: code, quantity: take });
        needed -= take;
      }
    }
  }
  return tasks;
}

/** Carries out the replenishment tasks. */
export function replenish(inventory: Inventory, date: string): Movement[] {
  return replenishmentTasks(inventory).map((task) => inventory.move({ ...task, date, reference: 'replenishment' }));
}
