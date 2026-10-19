import { AppError } from './errors.js';
import type { Metrics } from './metrics.js';

export interface Product {
  sku: string;
  name: string;
  basePriceCents: number;
  active: boolean;
}

/** A product as one tenant's customers see it. */
export interface CatalogItem {
  sku: string;
  name: string;
  priceCents: number;
  /** Whether the price is the tenant's own rather than the base price. */
  ownPrice: boolean;
}

const SKU = /^[A-Z0-9-]{2,24}$/;

const isPrice = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** The base catalog, and each tenant's own prices and hidden products (README, "The catalog"). */
export class Catalog {
  private readonly base = new Map<string, Product>();
  private readonly prices = new Map<string, Map<string, number>>();
  private readonly hidden = new Map<string, Set<string>>();

  constructor(private readonly metrics: Metrics) {}

  /** Adds or changes a product of the base catalog: an admin's write, which every tenant's catalog follows. */
  upsertBase(product: Product): Product {
    if (!SKU.test(product.sku) || product.name.trim() === '' || !isPrice(product.basePriceCents)) {
      throw new AppError('invalid_input', 'a product has a sku, a name and a base price in whole cents');
    }
    const stored: Product = { ...product, name: product.name.trim(), active: product.active !== false };
    this.base.set(stored.sku, stored);
    return { ...stored };
  }

  setPrice(tenantId: string, sku: string, priceCents: number): void {
    this.requireProduct(sku);
    if (!isPrice(priceCents)) {
      throw new AppError('invalid_input', 'a price is in whole cents, 0 or more');
    }
    const own = this.prices.get(tenantId) ?? new Map<string, number>();
    own.set(sku, priceCents);
    this.prices.set(tenantId, own);
  }

  clearPrice(tenantId: string, sku: string): void {
    this.requireProduct(sku);
    this.prices.get(tenantId)?.delete(sku);
  }

  hide(tenantId: string, sku: string): void {
    this.requireProduct(sku);
    const hidden = this.hidden.get(tenantId) ?? new Set<string>();
    hidden.add(sku);
    this.hidden.set(tenantId, hidden);
  }

  show(tenantId: string, sku: string): void {
    this.requireProduct(sku);
    this.hidden.get(tenantId)?.delete(sku);
  }

  /** What a tenant's customers see, by sku. Computed from the base catalog and the tenant's choices: costly. */
  view(tenantId: string): CatalogItem[] {
    this.metrics.increment('catalog.computed');
    const own = this.prices.get(tenantId);
    const hidden = this.hidden.get(tenantId);
    return [...this.base.values()]
      .filter((product) => product.active && !(hidden?.has(product.sku) ?? false))
      .sort((a, b) => (a.sku < b.sku ? -1 : 1))
      .map((product) => {
        const price = own?.get(product.sku);
        return {
          sku: product.sku,
          name: product.name,
          priceCents: price ?? product.basePriceCents,
          ownPrice: price !== undefined,
        };
      });
  }

  /** The price a tenant sells a product at; `not_found` for a product its customers cannot see. */
  priceOf(tenantId: string, sku: string): number {
    const product = this.base.get(sku);
    if (product === undefined || !product.active || (this.hidden.get(tenantId)?.has(sku) ?? false)) {
      throw new AppError('not_found', `no product ${sku}`);
    }
    return this.prices.get(tenantId)?.get(sku) ?? product.basePriceCents;
  }

  private requireProduct(sku: string): Product {
    const product = this.base.get(sku);
    if (product === undefined) {
      throw new AppError('not_found', `no product ${sku}`);
    }
    return product;
  }
}
