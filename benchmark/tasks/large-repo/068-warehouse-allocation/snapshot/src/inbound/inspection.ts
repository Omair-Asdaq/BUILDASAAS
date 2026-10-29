import { StockError } from '../errors.js';
import type { Inventory } from '../inventory/inventory.js';

/** Sample sizes by lot size (general inspection level II, simplified), and how many defects still pass. */
const PLAN: readonly { upTo: number; sample: number; accept: number }[] = [
  { upTo: 8, sample: 2, accept: 0 },
  { upTo: 15, sample: 3, accept: 0 },
  { upTo: 25, sample: 5, accept: 0 },
  { upTo: 50, sample: 8, accept: 0 },
  { upTo: 90, sample: 13, accept: 1 },
  { upTo: 150, sample: 20, accept: 1 },
  { upTo: 280, sample: 32, accept: 2 },
  { upTo: 500, sample: 50, accept: 3 },
  { upTo: 1200, sample: 80, accept: 5 },
  { upTo: 3200, sample: 125, accept: 7 },
  { upTo: Number.POSITIVE_INFINITY, sample: 200, accept: 10 },
];

export function samplingPlan(lotSize: number): { sample: number; accept: number } {
  if (!Number.isInteger(lotSize) || lotSize <= 0) {
    throw new StockError('invalid_quantity', 'a lot has a positive whole number of eaches');
  }
  const row = PLAN.find((entry) => lotSize <= entry.upTo) as (typeof PLAN)[number];
  return { sample: Math.min(row.sample, lotSize), accept: row.accept };
}

/** Judges a lot from its sample: too many defects puts it on hold, a pass lifts an inspection hold. */
export function inspectLot(inventory: Inventory, sku: string, lot: string, sampled: number, defects: number): 'accepted' | 'rejected' {
  const record = inventory.lots.get(sku, lot);
  const size = inventory.stock.list({ sku, lot }).reduce((total, balance) => total + balance.quantity, 0);
  const plan = samplingPlan(Math.max(size, 1));
  if (sampled < plan.sample) {
    throw new StockError('invalid_input', `a lot of ${size} needs a sample of ${plan.sample}, not ${sampled}`);
  }
  if (defects > plan.accept) {
    inventory.lots.hold(sku, lot, `failed inspection: ${defects} defects in ${sampled}`);
    return 'rejected';
  }
  if (record.held && record.holdReason?.startsWith('failed inspection') === true) {
    inventory.lots.release(sku, lot);
  }
  return 'accepted';
}
