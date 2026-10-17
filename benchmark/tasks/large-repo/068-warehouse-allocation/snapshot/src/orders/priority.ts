import type { Inventory } from '../inventory/inventory.js';
import type { Order } from './order.js';
import { daysBetween } from '../util/dates.js';

/**
 * The priority an order should have today: one step more urgent for every `stepDays` days it has waited
 * unshipped, never above 1.
 */
export function agedPriority(order: Order, today: string, stepDays = 3): number {
  const waited = Math.max(0, daysBetween(order.orderedAt, today));
  return Math.max(1, order.priority - Math.floor(waited / stepDays));
}

/** Orders whose aged priority is more urgent than their own, most urgent first. */
export function escalations(inventory: Inventory, today: string, stepDays = 3): { order: string; from: number; to: number }[] {
  return inventory.orders
    .all()
    .filter((order) => order.status !== 'shipped' && order.status !== 'cancelled')
    .map((order) => ({ order: order.id, from: order.priority, to: agedPriority(order, today, stepDays) }))
    .filter((entry) => entry.to < entry.from)
    .sort((a, b) => a.to - b.to || (a.order < b.order ? -1 : 1));
}
