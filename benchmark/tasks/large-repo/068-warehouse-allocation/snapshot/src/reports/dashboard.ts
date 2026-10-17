import { coveredForLine } from '../allocation/allocate.js';
import type { Inventory } from '../inventory/inventory.js';
import type { OrderStatus } from '../orders/order.js';

export interface Dashboard {
  readonly orders: Readonly<Record<OrderStatus, number>>;
  readonly lines: number;
  readonly requested: number;
  readonly covered: number;
  /** Covered over requested, for orders not cancelled, as a percentage to one decimal. */
  readonly fillRate: number;
  readonly backorderedLines: number;
  readonly reservations: number;
  readonly heldLots: number;
  readonly blockedLocations: number;
}

export function dashboard(inventory: Inventory): Dashboard {
  const orders: Record<OrderStatus, number> = { open: 0, allocated: 0, 'partially-allocated': 0, backordered: 0, picked: 0, shipped: 0, cancelled: 0 };
  let lines = 0;
  let requested = 0;
  let covered = 0;
  let backorderedLines = 0;
  for (const order of inventory.orders.all()) {
    orders[order.status] += 1;
    if (order.status === 'cancelled') {
      continue;
    }
    for (const line of order.lines) {
      const has = Math.min(line.quantity, coveredForLine(inventory, order, line.line));
      lines += 1;
      requested += line.quantity;
      covered += has;
      if (has < line.quantity) {
        backorderedLines += 1;
      }
    }
  }
  return {
    orders,
    lines,
    requested,
    covered,
    fillRate: requested === 0 ? 100 : Math.round((covered / requested) * 1000) / 10,
    backorderedLines,
    reservations: inventory.reservations.all().length,
    heldLots: inventory.lots.all().filter((lot) => lot.held).length,
    blockedLocations: [...inventory.locations.values()].filter((location) => location.blocked).length,
  };
}

/** A SKU's movements with a running balance (at one location, or everywhere). */
export function stockCard(inventory: Inventory, sku: string, location?: string): { id: number; date: string; kind: string; lot: string; in: number; out: number; balance: number }[] {
  let balance = 0;
  return inventory.ledger
    .forSku(sku)
    .filter((movement) => location === undefined || movement.from === location || movement.to === location)
    .map((movement) => {
      const incoming = location === undefined ? (movement.from === null ? movement.quantity : 0) : movement.to === location ? movement.quantity : 0;
      const outgoing = location === undefined ? (movement.to === null ? movement.quantity : 0) : movement.from === location ? movement.quantity : 0;
      balance += incoming - outgoing;
      return { id: movement.id, date: movement.date, kind: movement.kind, lot: movement.lot, in: incoming, out: outgoing, balance };
    });
}
