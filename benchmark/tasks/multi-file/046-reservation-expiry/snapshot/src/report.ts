import type { Catalog } from './catalog.js';
import type { StockLevel, StockLevels } from './stock.js';

export interface LowStockRow {
  readonly sku: string;
  readonly name: string;
  readonly available: number;
  readonly reorderLevel: number;
}

/** Every product's levels, sorted by SKU. */
export function stockSummary(catalog: Catalog, stock: StockLevels): StockLevel[] {
  return catalog.list().map((product) => stock.level(product.sku));
}

/** Products whose available units are at or below their reorder level, sorted by SKU. */
export function lowStock(catalog: Catalog, stock: StockLevels): LowStockRow[] {
  return catalog
    .list()
    .map((product) => ({
      sku: product.sku,
      name: product.name,
      available: stock.available(product.sku),
      reorderLevel: product.reorderLevel,
    }))
    .filter((row) => row.available <= row.reorderLevel);
}

/** A fixed-width table of the summary, one row per SKU. */
export function renderSummary(rows: readonly StockLevel[]): string {
  const header = `${'SKU'.padEnd(12)}${'on hand'.padStart(9)}${'reserved'.padStart(10)}${'available'.padStart(11)}`;
  const lines = rows.map(
    (row) =>
      `${row.sku.padEnd(12)}${String(row.onHand).padStart(9)}${String(row.reserved).padStart(10)}${String(row.available).padStart(11)}`,
  );
  return [header, ...lines].join('\n');
}
