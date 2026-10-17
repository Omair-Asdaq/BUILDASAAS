import type { Inventory } from '../inventory/inventory.js';
import { addDays, compareDates } from '../util/dates.js';

export interface ReorderAdvice {
  readonly sku: string;
  readonly dailyDemand: number;
  readonly safetyStock: number;
  readonly reorderPoint: number;
  readonly onHand: number;
  /** How much to order now (0 when above the reorder point). */
  readonly order: number;
}

/**
 * Reorder points from shipped demand over the last `days` days: daily mean d and standard deviation s,
 * safety stock z·s·√lead, reorder point d·lead + safety stock; below it, order up to the point plus
 * `cover` days of demand.
 */
export function reorderAdvice(inventory: Inventory, today: string, options: { days?: number; leadDays?: number; z?: number; cover?: number } = {}): ReorderAdvice[] {
  const days = options.days ?? 28;
  const lead = options.leadDays ?? 7;
  const z = options.z ?? 1.65;
  const cover = options.cover ?? 14;
  const start = addDays(today, -days + 1);
  const out: ReorderAdvice[] = [];
  for (const sku of [...inventory.skus.keys()].sort()) {
    const daily = new Array<number>(days).fill(0);
    for (const movement of inventory.ledger.forSku(sku)) {
      if (movement.kind === 'ship' && !movement.reference.startsWith('transfer:') && compareDates(movement.date, start) >= 0 && compareDates(movement.date, today) <= 0) {
        const index = Math.round((Date.parse(`${movement.date}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
        daily[index] = (daily[index] as number) + movement.quantity;
      }
    }
    const mean = daily.reduce((total, value) => total + value, 0) / days;
    if (mean === 0) {
      continue;
    }
    const deviation = Math.sqrt(daily.reduce((total, value) => total + (value - mean) ** 2, 0) / days);
    const safetyStock = Math.ceil(z * deviation * Math.sqrt(lead));
    const reorderPoint = Math.ceil(mean * lead) + safetyStock;
    const onHand = inventory.stock.total(sku);
    out.push({
      sku,
      dailyDemand: Math.round(mean * 100) / 100,
      safetyStock,
      reorderPoint,
      onHand,
      order: onHand > reorderPoint ? 0 : reorderPoint + Math.ceil(mean * cover) - onHand,
    });
  }
  return out;
}
