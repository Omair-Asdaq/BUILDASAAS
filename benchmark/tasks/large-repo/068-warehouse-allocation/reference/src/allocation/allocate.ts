import { StockError } from '../errors.js';
import type { Inventory } from '../inventory/inventory.js';
import { balanceKey } from '../inventory/stock.js';
import type { Order, OrderStatus } from '../orders/order.js';
import { compareDates } from '../util/dates.js';
import type { Reservation } from './reservations.js';
import { eligibleStock, planTakes } from './rules.js';

export interface LineResult {
  readonly line: number;
  readonly sku: string;
  readonly requested: number;
  /** Reserved (and picked) for the line in total, earlier allocations included. */
  readonly allocated: number;
  readonly backordered: number;
  /** The reservations this allocation made. */
  readonly reservations: readonly Reservation[];
}

export interface AllocationResult {
  readonly order: string;
  readonly status: OrderStatus;
  readonly lines: readonly LineResult[];
}

export function pickedForLine(order: Order, line: number): number {
  return order.picked.filter((stock) => stock.line === line).reduce((total, stock) => total + stock.quantity, 0);
}

export function shippedForLine(order: Order, line: number): number {
  return order.shipped.filter((entry) => entry.line === line).reduce((total, entry) => total + entry.quantity, 0);
}

/** What a line has: reserved, picked and shipped. */
export function coveredForLine(inventory: Inventory, order: Order, line: number): number {
  const reserved = inventory.reservations.forLine(order.id, line).reduce((total, reservation) => total + reservation.quantity, 0);
  return reserved + pickedForLine(order, line) + shippedForLine(order, line);
}

/** An order's status from what its lines have. */
export function orderStatus(inventory: Inventory, order: Order): OrderStatus {
  if (order.status === 'cancelled') {
    return order.status;
  }
  if (order.lines.every((line) => shippedForLine(order, line.line) >= line.quantity)) {
    return 'shipped';
  }
  if (order.lines.every((line) => pickedForLine(order, line.line) + shippedForLine(order, line.line) >= line.quantity)) {
    return 'picked';
  }
  const covered = order.lines.map((line) => coveredForLine(inventory, order, line.line));
  if (order.lines.every((line, index) => (covered[index] as number) >= line.quantity)) {
    return 'allocated';
  }
  return covered.some((quantity) => quantity > 0) ? 'partially-allocated' : 'backordered';
}

function assertAllocatable(order: Order): void {
  if (order.status === 'shipped' || order.status === 'cancelled' || order.status === 'picked') {
    throw new StockError('invalid_state', `order ${order.id} is ${order.status}`);
  }
}

/** The warehouses an order draws on, in order: its own, then (when it may split) the others by priority and code. */
export function sourcingOrder(inventory: Inventory, order: Order): string[] {
  if (!order.allowSplit) {
    return [order.warehouse];
  }
  const others = [...inventory.warehouses.values()]
    .filter((warehouse) => warehouse.code !== order.warehouse)
    .sort((a, b) => a.priority - b.priority || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
    .map((warehouse) => warehouse.code);
  return [order.warehouse, ...others];
}

/**
 * Reserves stock for what an order's lines still lack, by the allocation rules: eligible lots only, in
 * rotation order, whole cases first, warehouse by warehouse. A ship-complete order that cannot be covered
 * in full reserves nothing.
 */
export function allocateOrder(inventory: Inventory, orderId: string): AllocationResult {
  const order = inventory.orders.get(orderId);
  assertAllocatable(order);
  const minShelfLifeDays = order.customer === null ? 0 : inventory.customer(order.customer).minShelfLifeDays;
  const warehouses = sourcingOrder(inventory, order);
  const planned = new Map<string, number>();
  const plans = order.lines.map((line) => {
    let needed = line.quantity - coveredForLine(inventory, order, line.line);
    const takes: { warehouse: string; location: string; lot: string; quantity: number }[] = [];
    for (const warehouse of warehouses) {
      if (needed <= 0) {
        break;
      }
      const lots = eligibleStock(inventory, warehouse, line.sku, order.shipDate, minShelfLifeDays, planned);
      for (const take of planTakes(inventory.sku(line.sku), needed, lots)) {
        takes.push({ warehouse, ...take });
        const key = balanceKey(take.location, line.sku, take.lot);
        planned.set(key, (planned.get(key) ?? 0) + take.quantity);
        needed -= take.quantity;
      }
    }
    return { line, takes, short: needed > 0 };
  });
  const made = new Map<number, Reservation[]>();
  if (order.shipComplete && plans.some((plan) => plan.short)) {
    inventory.reservations.releaseOrder(order.id);
  } else {
    for (const plan of plans) {
      made.set(
        plan.line.line,
        plan.takes.map((take) => inventory.reservations.add({ order: order.id, line: plan.line.line, warehouse: take.warehouse, location: take.location, sku: plan.line.sku, lot: take.lot, quantity: take.quantity })),
      );
    }
  }
  const lines = order.lines.map((line): LineResult => {
    const allocated = coveredForLine(inventory, order, line.line);
    return { line: line.line, sku: line.sku, requested: line.quantity, allocated, backordered: Math.max(0, line.quantity - allocated), reservations: made.get(line.line) ?? [] };
  });
  order.status = orderStatus(inventory, order);
  return { order: order.id, status: order.status, lines };
}

/**
 * Allocates orders (every order when none are given) by priority, then order date, then id. Orders that
 * are fully allocated, picked, shipped or cancelled are skipped; partially allocated ones get what they lack.
 */
export function allocateAll(inventory: Inventory, orders?: readonly string[]): AllocationResult[] {
  const list = orders === undefined ? inventory.orders.all() : orders.map((id) => inventory.orders.get(id));
  return [...new Set(list)]
    .filter((order) => order.status === 'open' || order.status === 'partially-allocated' || order.status === 'backordered')
    .sort((a, b) => a.priority - b.priority || compareDates(a.orderedAt, b.orderedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((order) => allocateOrder(inventory, order.id));
}

/** Releases an order's reservations and allocates it again. */
export function reallocate(inventory: Inventory, orderId: string): AllocationResult {
  const order = inventory.orders.get(orderId);
  assertAllocatable(order);
  inventory.reservations.releaseOrder(order.id);
  return allocateOrder(inventory, order.id);
}

/** Gives back an order's reservations; returns them. */
export function releaseOrder(inventory: Inventory, orderId: string): Reservation[] {
  const order = inventory.orders.get(orderId);
  const released = inventory.reservations.releaseOrder(order.id);
  order.status = order.picked.length > 0 || order.shipped.length > 0 ? orderStatus(inventory, order) : 'open';
  return released;
}

export function cancelOrder(inventory: Inventory, orderId: string): Reservation[] {
  const order = inventory.orders.get(orderId);
  if (order.status === 'shipped') {
    throw new StockError('invalid_state', `order ${order.id} has shipped`);
  }
  if (order.picked.length > 0) {
    throw new StockError('invalid_state', `order ${order.id} has picked stock in staging; put it away first`);
  }
  const released = inventory.reservations.releaseOrder(order.id);
  order.status = 'cancelled';
  return released;
}
