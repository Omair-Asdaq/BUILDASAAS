import { Inventory } from '../inventory/inventory.js';
import type { Movement } from '../inventory/ledger.js';
import type { PackUnit } from '../model/sku.js';
import type { Order, OrderInput } from '../orders/order.js';

/** Receives stock at a location (dated 2026-01-05 unless said otherwise). */
export function put(
  inventory: Inventory,
  location: string,
  sku: string,
  quantity: number,
  options: { lot?: string; expiry?: string; date?: string; unit?: PackUnit; unitCost?: number } = {},
): Movement {
  return inventory.receive({ location, sku, quantity, date: options.date ?? '2026-01-05', lot: options.lot, expiry: options.expiry, unit: options.unit, unitCost: options.unitCost });
}

/** Adds an order with a line per `[sku, quantity]`: from W1, for ACME, ordered and shipping 2026-01-10 unless said otherwise. */
export function order(inventory: Inventory, id: string, lines: readonly (readonly [string, number])[], options: Partial<OrderInput> = {}): Order {
  return inventory.addOrder({
    id,
    warehouse: 'W1',
    customer: 'ACME',
    orderedAt: '2026-01-10',
    ...options,
    lines: lines.map(([sku, quantity], index) => ({ line: index + 1, sku, quantity })),
  });
}

/** An order's reservations as `location sku lot quantity`, in the order they were made. */
export function reserved(inventory: Inventory, orderId: string): string[] {
  return inventory.reservations.forOrder(orderId).map((reservation) => `${reservation.location} ${reservation.sku} ${reservation.lot} ${reservation.quantity}`);
}

/**
 * Two warehouses. W1 (priority 1): pick faces A-01-01-1 and A-01-02-1, case-pick C-01-01-1, reserve
 * R-02-01-1 and R-02-02-1, bulk B-03-01-1, STAGE-1, DOCK-1 and QA-1. W2 (priority 2): pick face
 * D-01-01-1, case-pick E-01-01-1, STAGE-2, DOCK-2 and QA-2. SKUs: WIDGET (inner 6, case 12), BOLT (no
 * packs), MILK (lot-tracked, case 6, 14 days shelf life). Customers: ACME (no minimum shelf life) and
 * FRESH (7 days).
 */
export function world(): Inventory {
  const inventory = new Inventory();
  inventory.addWarehouse({ code: 'W1', name: 'North', priority: 1 });
  inventory.addWarehouse({ code: 'W2', name: 'South', priority: 2 });
  for (const [code, kind, pickUnit] of [
    ['A-01-01-1', 'pick-face', 'each'],
    ['A-01-02-1', 'pick-face', 'each'],
    ['C-01-01-1', 'pick-face', 'case'],
    ['R-02-01-1', 'reserve', 'case'],
    ['R-02-02-1', 'reserve', 'case'],
    ['B-03-01-1', 'bulk', 'case'],
    ['STAGE-1', 'staging', 'each'],
    ['DOCK-1', 'dock', 'each'],
    ['QA-1', 'quarantine', 'each'],
  ] as const) {
    inventory.addLocation({ code, warehouse: 'W1', kind, pickUnit });
  }
  for (const [code, kind, pickUnit] of [
    ['D-01-01-1', 'pick-face', 'each'],
    ['E-01-01-1', 'pick-face', 'case'],
    ['STAGE-2', 'staging', 'each'],
    ['DOCK-2', 'dock', 'each'],
    ['QA-2', 'quarantine', 'each'],
  ] as const) {
    inventory.addLocation({ code, warehouse: 'W2', kind, pickUnit });
  }
  inventory.addSku({ code: 'WIDGET', packs: { inner: 6, case: 12 }, unitWeightGrams: 250, unitCost: 1.5 });
  inventory.addSku({ code: 'BOLT', unitWeightGrams: 20, unitCost: 0.1 });
  inventory.addSku({ code: 'MILK', packs: { case: 6 }, lotTracked: true, shelfLifeDays: 14, unitWeightGrams: 1000, unitCost: 0.9 });
  inventory.addCustomer({ code: 'ACME' });
  inventory.addCustomer({ code: 'FRESH', minShelfLifeDays: 7 });
  return inventory;
}
