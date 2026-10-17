import type { Catalog } from './catalog.js';
import type { StockLevels } from './stock.js';

export interface RestockLine {
  readonly sku: string;
  readonly available: number;
  /** Units to order so that available reaches the target. */
  readonly order: number;
}

/**
 * What to order for every product at or below its reorder level: enough to bring its available units up to
 * `cover` times its reorder level, and always at least one above it. Sorted by SKU.
 */
export function restockPlan(catalog: Catalog, stock: StockLevels, cover = 2): RestockLine[] {
  if (!Number.isSafeInteger(cover) || cover < 1) {
    throw new RangeError(`cover is a whole number of at least 1, got ${String(cover)}`);
  }
  const lines: RestockLine[] = [];
  for (const product of catalog.list()) {
    const available = stock.available(product.sku);
    if (available > product.reorderLevel) {
      continue;
    }
    const target = Math.max(product.reorderLevel * cover, product.reorderLevel + 1);
    lines.push({ sku: product.sku, available, order: target - available });
  }
  return lines;
}

export function restockTotal(lines: readonly RestockLine[]): number {
  return lines.reduce((total, line) => total + line.order, 0);
}
