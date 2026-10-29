import type { Inventory } from '../inventory/inventory.js';
import { addDays, compareDates, daysBetween } from '../util/dates.js';

export interface ExpiryRow {
  readonly sku: string;
  readonly lot: string;
  readonly expiry: string;
  /** Days from `today` to the expiry (negative once past). */
  readonly daysLeft: number;
  readonly onHand: number;
}

/** Lots with stock that expire within `withinDays` of today (expired ones included), soonest first. */
export function expiringStock(inventory: Inventory, today: string, withinDays: number): ExpiryRow[] {
  const horizon = addDays(today, withinDays);
  return inventory.lots
    .all()
    .filter((lot) => lot.expiry !== null && compareDates(lot.expiry, horizon) <= 0)
    .map((lot) => ({
      sku: lot.sku,
      lot: lot.code,
      expiry: lot.expiry as string,
      daysLeft: daysBetween(today, lot.expiry as string),
      onHand: inventory.stock.list({ sku: lot.sku, lot: lot.code }).reduce((total, balance) => total + balance.quantity, 0),
    }))
    .filter((row) => row.onHand > 0)
    .sort((a, b) => compareDates(a.expiry, b.expiry) || (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0) || (a.lot < b.lot ? -1 : 1));
}
