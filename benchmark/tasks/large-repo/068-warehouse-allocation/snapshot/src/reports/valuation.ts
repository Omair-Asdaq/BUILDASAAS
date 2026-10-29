import type { Inventory } from '../inventory/inventory.js';

export interface ValuationRow {
  readonly sku: string;
  readonly quantity: number;
  /** In currency units, to the cent. */
  readonly value: number;
}

/** Stock on hand valued at each lot's cost. */
export function valuation(inventory: Inventory): { rows: ValuationRow[]; total: number } {
  const rows = new Map<string, { quantity: number; cents: number }>();
  for (const balance of inventory.stock.list()) {
    const lot = inventory.lots.get(balance.sku, balance.lot);
    const row = rows.get(balance.sku) ?? { quantity: 0, cents: 0 };
    row.quantity += balance.quantity;
    row.cents += Math.round(lot.unitCost * 100) * balance.quantity;
    rows.set(balance.sku, row);
  }
  const out = [...rows].sort(([a], [b]) => (a < b ? -1 : 1)).map(([sku, row]) => ({ sku, quantity: row.quantity, value: row.cents / 100 }));
  return { rows: out, total: Math.round(out.reduce((total, row) => total + row.value * 100, 0)) / 100 };
}

/** How full each location with a capacity is, in walk order. */
export function occupancy(inventory: Inventory, warehouse: string): { location: string; used: number; capacity: number; percent: number }[] {
  return inventory
    .locationsIn(warehouse)
    .filter((location) => location.capacity > 0)
    .map((location) => {
      const used = inventory.stock.atLocation(location.code);
      return { location: location.code, used, capacity: location.capacity, percent: Math.round((used / location.capacity) * 1000) / 10 };
    });
}
