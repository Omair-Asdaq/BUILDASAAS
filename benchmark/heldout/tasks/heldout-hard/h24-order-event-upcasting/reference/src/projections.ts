import { fold } from './aggregate.js';
import type { OrderState, OrderStatus } from './aggregate.js';
import { decode } from './codec.js';
import type { OrderEvent } from './events.js';
import type { EventStore } from './store.js';

interface Folded {
  state: OrderState;
  /** The day the order was placed: the day its first event was appended. */
  placedOn: string;
}

/** Every order in the store, folded. */
function folded(store: EventStore): Folded[] {
  const streams = new Map<string, { events: OrderEvent[]; placedOn: string }>();
  for (const envelope of store.all()) {
    const entry = streams.get(envelope.stream) ?? { events: [], placedOn: envelope.at.slice(0, 10) };
    entry.events.push(decode(envelope));
    streams.set(envelope.stream, entry);
  }
  const orders: Folded[] = [];
  for (const { events, placedOn } of streams.values()) {
    const state = fold(events);
    if (state !== null) {
      orders.push({ state, placedOn });
    }
  }
  return orders;
}

export interface RevenueRow {
  day: string;
  currency: string;
  totalMinor: number;
}

/** The revenue of the orders placed each day, per currency, cancelled orders left out, by day and currency. */
export function revenueByDay(store: EventStore): RevenueRow[] {
  const totals = new Map<string, RevenueRow>();
  for (const { state, placedOn } of folded(store)) {
    if (state.status === 'cancelled') {
      continue;
    }
    const key = `${placedOn} ${state.currency}`;
    const row = totals.get(key) ?? { day: placedOn, currency: state.currency, totalMinor: 0 };
    totals.set(key, { ...row, totalMinor: row.totalMinor + state.totalMinor });
  }
  return [...totals.values()].sort((a, b) =>
    a.day === b.day ? (a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0) : a.day < b.day ? -1 : 1,
  );
}

export interface CustomerOrder {
  orderId: string;
  status: OrderStatus;
  currency: string;
  totalMinor: number;
  placedOn: string;
}

/** A customer's orders, oldest first. */
export function customerOrders(store: EventStore, customer: string): CustomerOrder[] {
  return folded(store)
    .filter(({ state }) => state.customer === customer)
    .sort((a, b) =>
      a.placedOn === b.placedOn
        ? a.state.orderId < b.state.orderId
          ? -1
          : 1
        : a.placedOn < b.placedOn
          ? -1
          : 1,
    )
    .map(({ state, placedOn }) => ({
      orderId: state.orderId,
      status: state.status,
      currency: state.currency,
      totalMinor: state.totalMinor,
      placedOn,
    }));
}

/** The orders still to ship, by id. */
export function openOrders(store: EventStore): string[] {
  return folded(store)
    .filter(({ state }) => state.status === 'placed')
    .map(({ state }) => state.orderId)
    .sort();
}
