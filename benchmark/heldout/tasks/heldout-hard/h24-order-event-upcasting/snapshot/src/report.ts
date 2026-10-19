import { fold } from './aggregate.js';
import { decode } from './codec.js';
import type { EventStore } from './store.js';
import { openOrders } from './projections.js';
import { orderStream } from './events.js';

export interface PickLine {
  orderId: string;
  customer: string;
  sku: string;
  qty: number;
}

/** What the warehouse picks for the open orders: one line per order line, by order and then by sku. */
export function pickList(store: EventStore): PickLine[] {
  const lines: PickLine[] = [];
  for (const orderId of openOrders(store)) {
    const state = fold(store.stream(orderStream(orderId)).map(decode));
    if (state === null) {
      continue;
    }
    for (const line of [...state.lines].sort((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0))) {
      lines.push({ orderId, customer: state.customer, sku: line.sku, qty: line.qty });
    }
  }
  return lines;
}

/** The pick list as text: a header, then `order  customer  qty × sku` per line. */
export function renderPickList(store: EventStore): string {
  const lines = pickList(store);
  if (lines.length === 0) {
    return 'Nothing to pick.';
  }
  return [
    `Pick list (${String(lines.length)} line(s))`,
    ...lines.map((line) => `${line.orderId.padEnd(12)}${line.customer.padEnd(16)}${String(line.qty)} × ${line.sku}`),
  ].join('\n');
}

/** How many of each sku the open orders need, by sku. */
export function skuDemand(store: EventStore): { sku: string; qty: number }[] {
  const demand = new Map<string, number>();
  for (const line of pickList(store)) {
    demand.set(line.sku, (demand.get(line.sku) ?? 0) + line.qty);
  }
  return [...demand].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([sku, qty]) => ({ sku, qty }));
}
