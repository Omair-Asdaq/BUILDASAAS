import type { Order } from './orders.js';

const cell = (value: string): string => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

/** A tenant's sales as CSV, a row per order line, oldest first: for the tenant's accountant. */
export function salesCsv(orders: readonly Order[]): string {
  const rows: string[][] = [['order', 'placed_at', 'sku', 'qty', 'unit_price_cents', 'line_total_cents']];
  for (const order of orders) {
    for (const line of order.lines) {
      rows.push([
        order.id,
        order.placedAt,
        line.sku,
        String(line.qty),
        String(line.unitPriceCents),
        String(line.qty * line.unitPriceCents),
      ]);
    }
  }
  return rows.map((row) => row.map(cell).join(',')).join('\n');
}
