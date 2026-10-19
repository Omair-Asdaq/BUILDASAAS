import type { TtlCache } from './cache.js';
import { statsKey } from './cache-keys.js';
import type { Catalog } from './catalog.js';
import { AppError } from './errors.js';
import type { Metrics } from './metrics.js';

export interface OrderLine {
  sku: string;
  qty: number;
  unitPriceCents: number;
}

export interface Order {
  id: string;
  tenantId: string;
  lines: OrderLine[];
  totalCents: number;
  placedAt: string;
}

/** A tenant's dashboard numbers. */
export interface Stats {
  orders: number;
  revenueCents: number;
  /** The five best-selling products by quantity, then by sku. */
  topProducts: { sku: string; qty: number }[];
}

const TOP = 5;

const copy = (stats: Stats): Stats => ({ ...stats, topProducts: stats.topProducts.map((entry) => ({ ...entry })) });

export class OrderService {
  private readonly orders: Order[] = [];
  private sequence = 0;

  constructor(
    private readonly catalog: Catalog,
    private readonly metrics: Metrics,
    private readonly clock: () => Date,
    private readonly cache: TtlCache<Stats>,
  ) {}

  /** Places an order at the tenant's prices; the tenant's cached dashboard goes with the write (README, rule 2). */
  place(tenantId: string, items: readonly { sku: string; qty: number }[]): Order {
    if (items.length === 0) {
      throw new AppError('invalid_input', 'an order has at least one item');
    }
    const lines = items.map((item) => {
      if (!Number.isInteger(item.qty) || item.qty < 1) {
        throw new AppError('invalid_input', `${item.sku}: a quantity is a whole number of at least 1`);
      }
      return { sku: item.sku, qty: item.qty, unitPriceCents: this.catalog.priceOf(tenantId, item.sku) };
    });
    this.sequence += 1;
    const order: Order = {
      id: `o${String(this.sequence)}`,
      tenantId,
      lines,
      totalCents: lines.reduce((total, line) => total + line.qty * line.unitPriceCents, 0),
      placedAt: this.clock().toISOString(),
    };
    this.orders.push(order);
    this.cache.delete(statsKey(tenantId));
    return { ...order, lines: lines.map((line) => ({ ...line })) };
  }

  /** A tenant's orders, oldest first. */
  list(tenantId: string): Order[] {
    return this.orders
      .filter((order) => order.tenantId === tenantId)
      .map((order) => ({ ...order, lines: order.lines.map((line) => ({ ...line })) }));
  }

  /** A tenant's dashboard numbers: from its cache entry, or computed over all its orders (costly) and kept. */
  stats(tenantId: string): Stats {
    const cached = this.cache.get(statsKey(tenantId));
    if (cached !== undefined) {
      return copy(cached);
    }
    const computed = this.compute(tenantId);
    this.cache.set(statsKey(tenantId), copy(computed));
    return computed;
  }

  private compute(tenantId: string): Stats {
    this.metrics.increment('stats.computed');
    const orders = this.list(tenantId);
    const sold = new Map<string, number>();
    for (const line of orders.flatMap((order) => order.lines)) {
      sold.set(line.sku, (sold.get(line.sku) ?? 0) + line.qty);
    }
    return {
      orders: orders.length,
      revenueCents: orders.reduce((total, order) => total + order.totalCents, 0),
      topProducts: [...sold]
        .sort(([skuA, qtyA], [skuB, qtyB]) => qtyB - qtyA || (skuA < skuB ? -1 : 1))
        .slice(0, TOP)
        .map(([sku, qty]) => ({ sku, qty })),
    };
  }
}
