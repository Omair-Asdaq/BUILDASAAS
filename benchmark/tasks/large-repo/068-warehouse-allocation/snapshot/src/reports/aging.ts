import type { Inventory } from '../inventory/inventory.js';
import { daysBetween } from '../util/dates.js';

export const AGE_BUCKETS = ['0-30', '31-60', '61-90', '90+'] as const;

export type AgeBucket = (typeof AGE_BUCKETS)[number];

export function bucketFor(days: number): AgeBucket {
  return days <= 30 ? '0-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '90+';
}

/** Stock on hand per SKU by how long ago its lot was received. */
export function agingReport(inventory: Inventory, today: string): { sku: string; buckets: Record<AgeBucket, number> }[] {
  const rows = new Map<string, Record<AgeBucket, number>>();
  for (const balance of inventory.stock.list()) {
    const lot = inventory.lots.get(balance.sku, balance.lot);
    const buckets = rows.get(balance.sku) ?? { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
    buckets[bucketFor(daysBetween(lot.receivedAt, today))] += balance.quantity;
    rows.set(balance.sku, buckets);
  }
  return [...rows].sort(([a], [b]) => (a < b ? -1 : 1)).map(([sku, buckets]) => ({ sku, buckets }));
}
