import { coveredForLine } from '../allocation/allocate.js';
import type { Asn } from '../inbound/asn.js';
import type { Inventory } from '../inventory/inventory.js';
import { compareDates, daysBetween } from '../util/dates.js';

export interface BackorderLine {
  readonly order: string;
  readonly line: number;
  readonly sku: string;
  readonly missing: number;
  /** Days since the order was placed. */
  readonly age: number;
  /** When announced inbound stock should cover it, or null. */
  readonly promise: string | null;
}

/**
 * Lines still short, oldest orders first; each promised the expected date of the first open ASN whose
 * not-yet-received quantity of the SKU, after the earlier backorders on it, covers what is missing.
 */
export function backorders(inventory: Inventory, today: string, asns: readonly Asn[] = []): BackorderLine[] {
  const short = inventory.orders
    .all()
    .filter((order) => order.status !== 'cancelled' && order.status !== 'shipped')
    .flatMap((order) =>
      order.lines
        .map((line) => ({ order, line, missing: line.quantity - coveredForLine(inventory, order, line.line) }))
        .filter((entry) => entry.missing > 0),
    )
    .sort((a, b) => compareDates(a.order.orderedAt, b.order.orderedAt) || a.order.priority - b.order.priority || (a.order.id < b.order.id ? -1 : 1) || a.line.line - b.line.line);
  const inbound = asns
    .filter((asn) => asn.status !== 'closed')
    .flatMap((asn) => asn.lines.map((line) => ({ sku: line.sku, date: asn.expectedOn, left: Math.max(0, line.expected - line.received) })))
    .sort((a, b) => compareDates(a.date, b.date));
  return short.map((entry) => {
    let need = entry.missing;
    let promise: string | null = null;
    for (const supply of inbound.filter((candidate) => candidate.sku === entry.line.sku && candidate.left > 0)) {
      const take = Math.min(need, supply.left);
      supply.left -= take;
      need -= take;
      if (need === 0) {
        promise = supply.date;
        break;
      }
    }
    return { order: entry.order.id, line: entry.line.line, sku: entry.line.sku, missing: entry.missing, age: daysBetween(entry.order.orderedAt, today), promise };
  });
}
