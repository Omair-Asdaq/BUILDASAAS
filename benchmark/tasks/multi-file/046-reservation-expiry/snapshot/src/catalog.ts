import { InventoryError } from './errors.js';

export interface Product {
  readonly sku: string;
  readonly name: string;
  /** At or below this many available, the product is reported as low on stock. */
  readonly reorderLevel: number;
}

const SKU = /^[A-Z]{2,5}-\d{3,6}$/;

export function assertSku(sku: string): string {
  if (!SKU.test(sku)) {
    throw new InventoryError('invalid_sku', `'${sku}' is not a SKU like TEE-0042`);
  }
  return sku;
}

/** A whole number of units: at least 1, or at least 0 when `allowZero`. */
export function assertQuantity(quantity: number, options: { allowZero?: boolean } = {}): number {
  const minimum = options.allowZero === true ? 0 : 1;
  if (!Number.isSafeInteger(quantity) || quantity < minimum) {
    throw new InventoryError('invalid_quantity', `a quantity is a whole number of at least ${String(minimum)}, got ${String(quantity)}`);
  }
  return quantity;
}

export class Catalog {
  private readonly products = new Map<string, Product>();

  add(sku: string, name: string, reorderLevel: number): Product {
    assertSku(sku);
    assertQuantity(reorderLevel, { allowZero: true });
    if (this.products.has(sku)) {
      throw new InventoryError('duplicate', `product ${sku} already exists`);
    }
    const product = { sku, name: name.trim() === '' ? sku : name.trim(), reorderLevel };
    this.products.set(sku, product);
    return product;
  }

  has(sku: string): boolean {
    return this.products.has(sku);
  }

  get(sku: string): Product {
    const product = this.products.get(sku);
    if (product === undefined) {
      throw new InventoryError('unknown_sku', `there is no product ${sku}`);
    }
    return product;
  }

  /** Every product, sorted by SKU. */
  list(): Product[] {
    return [...this.products.values()].sort((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0));
  }
}
