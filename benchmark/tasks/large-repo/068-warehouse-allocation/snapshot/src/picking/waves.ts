import type { Inventory } from '../inventory/inventory.js';
import type { Order } from '../orders/order.js';
import { compareDates } from '../util/dates.js';

export interface WaveOptions {
  /** Most orders in a wave. */
  readonly maxOrders?: number;
  /** Most eaches in a wave (an order bigger than this gets a wave of its own). */
  readonly maxUnits?: number;
}

export interface Wave {
  readonly number: number;
  readonly warehouse: string;
  readonly orders: readonly string[];
  readonly units: number;
  readonly tasks: number;
}

/** Groups orders with reservations into waves per warehouse: by ship date, then priority, then id. */
export function planWaves(inventory: Inventory, options: WaveOptions = {}): Wave[] {
  const maxOrders = options.maxOrders ?? Number.POSITIVE_INFINITY;
  const maxUnits = options.maxUnits ?? Number.POSITIVE_INFINITY;
  const byWarehouse = new Map<string, { order: Order; units: number; tasks: number }[]>();
  for (const order of inventory.orders.all()) {
    const reservations = inventory.reservations.forOrder(order.id);
    for (const warehouse of new Set(reservations.map((reservation) => reservation.warehouse))) {
      const mine = reservations.filter((reservation) => reservation.warehouse === warehouse);
      const list = byWarehouse.get(warehouse) ?? [];
      list.push({ order, units: mine.reduce((total, reservation) => total + reservation.quantity, 0), tasks: mine.length });
      byWarehouse.set(warehouse, list);
    }
  }
  const waves: Wave[] = [];
  for (const warehouse of [...byWarehouse.keys()].sort()) {
    const entries = (byWarehouse.get(warehouse) ?? []).sort(
      (a, b) => compareDates(a.order.shipDate, b.order.shipDate) || a.order.priority - b.order.priority || (a.order.id < b.order.id ? -1 : 1),
    );
    let current: { orders: string[]; units: number; tasks: number } | null = null;
    const close = () => {
      if (current !== null && current.orders.length > 0) {
        waves.push({ number: waves.length + 1, warehouse, ...current });
      }
      current = null;
    };
    for (const entry of entries) {
      const open = current as { orders: string[]; units: number; tasks: number } | null;
      if (open !== null && (open.orders.length >= maxOrders || open.units + entry.units > maxUnits)) {
        close();
      }
      current ??= { orders: [], units: 0, tasks: 0 };
      current.orders.push(entry.order.id);
      current.units += entry.units;
      current.tasks += entry.tasks;
    }
    close();
  }
  return waves;
}
