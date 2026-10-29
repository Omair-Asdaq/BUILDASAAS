import { StockError } from '../errors.js';
import type { Inventory } from '../inventory/inventory.js';
import type { Order } from '../orders/order.js';
import { formatCsv, parseCsv } from '../util/csv.js';
import { groupBy } from '../util/table.js';

const ORDER_COLUMNS = ['order', 'customer', 'warehouse', 'line', 'sku', 'quantity', 'priority', 'ordered', 'ship', 'complete', 'split'];

function flag(value: string, column: string, row: number): boolean {
  if (value === '' || value === 'no' || value === 'false' || value === '0') {
    return false;
  }
  if (value === 'yes' || value === 'true' || value === '1') {
    return true;
  }
  throw new StockError('invalid_input', `row ${row}: ${column} is yes or no, not ${value}`);
}

function whole(value: string, column: string, row: number): number {
  if (!/^\d+$/.test(value)) {
    throw new StockError('invalid_input', `row ${row}: ${column} must be a whole number, not '${value}'`);
  }
  return Number(value);
}

/** Orders from CSV, one row per line; the order's own columns are taken from its first row. */
export function importOrders(inventory: Inventory, text: string): Order[] {
  const rows = parseCsv(text);
  if (rows.length > 0) {
    const missing = ORDER_COLUMNS.filter((column) => !(column in (rows[0] as Record<string, string>)));
    if (missing.length > 0) {
      throw new StockError('invalid_input', `the CSV lacks ${missing.join(', ')}`);
    }
  }
  const numbered = rows.map((row, index) => ({ row, number: index + 2 }));
  return [...groupBy(numbered, (entry) => entry.row.order ?? '')].map(([id, entries]) => {
    const first = entries[0] as { row: Record<string, string>; number: number };
    return inventory.addOrder({
      id,
      customer: first.row.customer === '' ? null : (first.row.customer as string),
      warehouse: first.row.warehouse as string,
      priority: first.row.priority === '' ? undefined : whole(first.row.priority as string, 'priority', first.number),
      orderedAt: first.row.ordered as string,
      shipDate: first.row.ship === '' ? undefined : first.row.ship,
      shipComplete: flag(first.row.complete as string, 'complete', first.number),
      allowSplit: flag(first.row.split as string, 'split', first.number),
      lines: entries.map((entry) => ({ line: whole(entry.row.line as string, 'line', entry.number), sku: entry.row.sku as string, quantity: whole(entry.row.quantity as string, 'quantity', entry.number) })),
    });
  });
}

/** Every balance as CSV: location, SKU, lot, expiry, quantity, reserved. */
export function exportStock(inventory: Inventory): string {
  return formatCsv(
    ['location', 'sku', 'lot', 'expiry', 'quantity', 'reserved'],
    inventory.stock
      .list()
      .map((balance) => [balance.location, balance.sku, balance.lot, inventory.lots.get(balance.sku, balance.lot).expiry ?? '', balance.quantity, inventory.reservations.reserved(balance.location, balance.sku, balance.lot)]),
  );
}
