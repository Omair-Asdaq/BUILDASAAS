import { StockError } from '../errors.js';
import type { Inventory } from '../inventory/inventory.js';
import type { Order, OrderStatus } from '../orders/order.js';
import type { Reservation } from './reservations.js';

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

/**
 * Reserves stock for what an order's lines still lack: each line takes stock of its SKU in the order's
 * warehouse at pickable locations, in walk sequence, whatever is free there.
 */
export function allocateOrder(inventory: Inventory, orderId: string): AllocationResult {
  const order = inventory.orders.get(orderId);
  assertAllocatable(order);
  const lines = order.lines.map((line): LineResult => {
    let needed = line.quantity - coveredForLine(inventory, order, line.line);
    const made: Reservation[] = [];
    for (const location of inventory.locationsIn(order.warehouse)) {
      for (const balance of inventory.stock.list({ sku: line.sku, location: location.code })) {
        if (needed <= 0) {
          break;
        }
        const free = inventory.available(location.code, line.sku, balance.lot);
        if (free <= 0) {
          continue;
        }
        const take = Math.min(free, needed);
        made.push(inventory.reservations.add({ order: order.id, line: line.line, warehouse: order.warehouse, location: location.code, sku: line.sku, lot: balance.lot, quantity: take }));
        needed -= take;
      }
    }
    const allocated = coveredForLine(inventory, order, line.line);
    return { line: line.line, sku: line.sku, requested: line.quantity, allocated, backordered: Math.max(0, line.quantity - allocated), reservations: made };
  });
  order.status = orderStatus(inventory, order);
  return { order: order.id, status: order.status, lines };
}

/** Allocates orders one after another, in the order given (every open order, by id, when none are). */
export function allocateAll(inventory: Inventory, orders?: readonly string[]): AllocationResult[] {
  const ids = orders ?? inventory.orders.open().map((order) => order.id);
  return ids
    .map((id) => inventory.orders.get(id))
    .filter((order) => order.status === 'open' || order.status === 'partially-allocated' || order.status === 'backordered')
    .map((order) => allocateOrder(inventory, order.id));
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
