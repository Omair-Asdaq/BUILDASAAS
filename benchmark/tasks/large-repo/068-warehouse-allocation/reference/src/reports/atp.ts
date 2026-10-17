import type { Inventory } from '../inventory/inventory.js';
import { compareDates } from '../util/dates.js';

export interface AtpRow {
  readonly sku: string;
  readonly warehouse: string;
  readonly onHand: number;
  readonly reserved: number;
  /** On hand that cannot be promised: at unpickable or blocked locations, or in held lots. */
  readonly unavailable: number;
  readonly available: number;
}

export interface AtpOptions {
  readonly warehouse?: string;
  /** The day the promise is for. */
  readonly date?: string;
}

/** What can still be promised of a SKU, per warehouse. */
export function availableToPromise(inventory: Inventory, sku: string, options: AtpOptions = {}): AtpRow[] {
  inventory.sku(sku);
  const warehouses = [...inventory.warehouses.keys()].filter((code) => options.warehouse === undefined || code === options.warehouse).sort();
  return warehouses.map((warehouse) => {
    const locations = new Set(inventory.locationsIn(warehouse).map((location) => location.code));
    const balances = inventory.stock.list({ sku, locations });
    const onHand = balances.reduce((total, balance) => total + balance.quantity, 0);
    const reserved = inventory.reservations.reservedForSku(sku, warehouse);
    const expired = (lot: string) => {
      const expiry = inventory.lots.get(sku, lot).expiry;
      return options.date !== undefined && expiry !== null && compareDates(expiry, options.date) <= 0;
    };
    const available = balances.reduce((total, balance) => total + (expired(balance.lot) ? 0 : inventory.available(balance.location, sku, balance.lot)), 0);
    return { sku, warehouse, onHand, reserved, unavailable: onHand - reserved - available, available };
  });
}
