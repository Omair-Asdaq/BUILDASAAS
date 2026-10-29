import { StockError } from '../errors.js';
import type { Reservation } from '../allocation/reservations.js';
import type { Inventory } from '../inventory/inventory.js';
import type { Movement } from '../inventory/ledger.js';
import { addDays, checkDate, compareDates } from '../util/dates.js';

export interface CountSheet {
  readonly location: string;
  readonly date: string;
  readonly lines: readonly { readonly sku: string; readonly lot: string; readonly expected: number }[];
}

export interface Variance {
  readonly sku: string;
  readonly lot: string;
  readonly expected: number;
  readonly counted: number;
  readonly delta: number;
}

export interface CountResult {
  readonly location: string;
  readonly variances: readonly Variance[];
  readonly adjustments: readonly Movement[];
  /** Reservations given up because a count found less than was reserved. */
  readonly released: readonly Reservation[];
}

const lastCounted = new WeakMap<Inventory, Map<string, string>>();

/** What the books say a location holds, to be counted blind. */
export function startCount(inventory: Inventory, location: string, date: string): CountSheet {
  inventory.location(location);
  return {
    location,
    date: checkDate(date),
    lines: inventory.stock.list({ location }).map((balance) => ({ sku: balance.sku, lot: balance.lot, expected: balance.quantity })),
  };
}

/**
 * Records a count: every difference from the sheet becomes an adjustment. Stock found that the sheet did
 * not list is added. If the location moved since the sheet was printed, the count must be redone.
 */
export function recordCount(inventory: Inventory, sheet: CountSheet, counted: readonly { sku: string; lot: string; quantity: number }[], date: string): CountResult {
  for (const line of sheet.lines) {
    if (inventory.onHand(sheet.location, line.sku, line.lot) !== line.expected) {
      throw new StockError('invalid_state', `${sheet.location} changed since the count sheet was made; count it again`);
    }
  }
  const variances: Variance[] = [];
  const keys = new Set<string>();
  for (const line of sheet.lines) {
    keys.add(`${line.sku}|${line.lot}`);
    const found = counted.filter((entry) => entry.sku === line.sku && entry.lot === line.lot).reduce((total, entry) => total + entry.quantity, 0);
    if (found !== line.expected) {
      variances.push({ sku: line.sku, lot: line.lot, expected: line.expected, counted: found, delta: found - line.expected });
    }
  }
  for (const entry of counted) {
    if (!keys.has(`${entry.sku}|${entry.lot}`)) {
      inventory.lots.get(entry.sku, entry.lot);
      keys.add(`${entry.sku}|${entry.lot}`);
      const found = counted.filter((other) => other.sku === entry.sku && other.lot === entry.lot).reduce((total, other) => total + other.quantity, 0);
      if (found > 0) {
        variances.push({ sku: entry.sku, lot: entry.lot, expected: 0, counted: found, delta: found });
      }
    }
  }
  const adjustments: Movement[] = [];
  const released: Reservation[] = [];
  for (const variance of variances) {
    const result = inventory.adjust({ sku: variance.sku, lot: variance.lot, location: sheet.location, delta: variance.delta, date, reason: 'cycle count' });
    adjustments.push(result.movement);
    released.push(...result.released);
  }
  const marks = lastCounted.get(inventory) ?? new Map<string, string>();
  marks.set(sheet.location, checkDate(date));
  lastCounted.set(inventory, marks);
  return { location: sheet.location, variances, adjustments, released };
}

/** A warehouse's storage locations not counted in the last `everyDays` days, in walk order. */
export function countsDue(inventory: Inventory, warehouse: string, today: string, everyDays: number): string[] {
  const marks = lastCounted.get(inventory) ?? new Map<string, string>();
  const cutoff = addDays(today, -everyDays);
  return inventory
    .locationsIn(warehouse, ['pick-face', 'reserve', 'bulk'])
    .filter((location) => {
      const last = marks.get(location.code);
      return last === undefined || compareDates(last, cutoff) <= 0;
    })
    .map((location) => location.code);
}
