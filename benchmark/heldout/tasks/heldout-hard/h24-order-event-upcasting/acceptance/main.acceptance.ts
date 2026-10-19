// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { StoreError } from '../snapshot/src/errors.js';
import type { EventEnvelope } from '../snapshot/src/events.js';
import { OrderService } from '../snapshot/src/orders.js';
import { customerOrders, revenueByDay } from '../snapshot/src/projections.js';
import { EventStore } from '../snapshot/src/store.js';

// The change under test is new API; it is reached through a loose view.
type Line = { sku: string; qty: number; unitPrice: string };
type MultiCurrency = Omit<OrderService, 'place'> & {
  place(orderId: string, customer: string, lines: Line[], currency?: string): unknown;
};

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof StoreError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a StoreError');
}

/** The store's history: orders placed before multi-currency, written at version 1. */
const HISTORY: EventEnvelope[] = [
  {
    stream: 'order-A-100',
    seq: 1,
    position: 1,
    type: 'OrderPlaced',
    version: 1,
    at: '2025-11-02T10:00:00.000Z',
    data: JSON.stringify({ orderId: 'A-100', customer: 'ada', lines: [{ sku: 'MUG', qty: 3, unitPrice: '4.25' }], total: '12.75' }),
  },
  {
    stream: 'order-A-101',
    seq: 1,
    position: 2,
    type: 'OrderPlaced',
    version: 1,
    at: '2025-11-02T15:30:00.000Z',
    data: JSON.stringify({
      orderId: 'A-101',
      customer: 'bob',
      lines: [
        { sku: 'TEE', qty: 1, unitPrice: '19.90' },
        { sku: 'MUG', qty: 2, unitPrice: '4.25' },
      ],
      total: '28.40',
    }),
  },
  {
    stream: 'order-A-100',
    seq: 2,
    position: 3,
    type: 'OrderShipped',
    version: 1,
    at: '2025-11-03T09:00:00.000Z',
    data: JSON.stringify({ orderId: 'A-100', carrier: 'dhl' }),
  },
];

function shop(withHistory: boolean) {
  const store = new EventStore(() => new Date('2026-10-19T08:00:00.000Z'));
  if (withHistory) {
    store.load(HISTORY);
  }
  return { store, orders: new OrderService(store) as unknown as MultiCurrency };
}

describe('orders in several currencies', () => {
  it('records an order in the currency given, as OrderPlaced version 2 in minor units', () => {
    const { store, orders } = shop(false);
    orders.place('U-1', 'cy', [
      { sku: 'MUG', qty: 2, unitPrice: '5.00' },
      { sku: 'CAP', qty: 1, unitPrice: '12.99' },
    ], 'USD');
    const [raw] = store.stream('order-U-1');
    expect(raw).toMatchObject({ type: 'OrderPlaced', version: 2 });
    expect(JSON.parse(raw?.data ?? '{}')).toEqual({
      orderId: 'U-1',
      customer: 'cy',
      currency: 'USD',
      lines: [
        { sku: 'MUG', qty: 2, unitPriceMinor: 500 },
        { sku: 'CAP', qty: 1, unitPriceMinor: 1299 },
      ],
      totalMinor: 2299,
    });
    expect(orders.get('U-1')).toMatchObject({ currency: 'USD', totalMinor: 2299, status: 'placed' });
  });

  it('places an order given no currency in euros, as orders always were, and refuses an unknown one', () => {
    const { store, orders } = shop(false);
    orders.place('E-1', 'di', [{ sku: 'MUG', qty: 1, unitPrice: '4.25' }]);
    expect(JSON.parse(store.stream('order-E-1')[0]?.data ?? '{}')).toMatchObject({ currency: 'EUR', totalMinor: 425 });
    expect(code(() => orders.place('X-1', 'di', [{ sku: 'MUG', qty: 1, unitPrice: '4.25' }], 'JPY'))).toBe('invalid_input');
    expect(store.all()).toHaveLength(1);
  });
});

describe('the version 1 history', () => {
  it('is read as version 2: in euros, its amounts in minor units', () => {
    const { orders } = shop(true);
    expect(orders.readStream('A-101')[0]).toMatchObject({
      type: 'OrderPlaced',
      version: 2,
      orderId: 'A-101',
      customer: 'bob',
      currency: 'EUR',
      lines: [
        { sku: 'TEE', qty: 1, unitPriceMinor: 1990 },
        { sku: 'MUG', qty: 2, unitPriceMinor: 425 },
      ],
      totalMinor: 2840,
    });
    expect(orders.get('A-100')).toMatchObject({ currency: 'EUR', status: 'shipped', totalMinor: 1275, carrier: 'dhl' });
  });

  it('stays in the store exactly as it was written, whatever the service does', () => {
    const { store, orders } = shop(true);
    const written = JSON.parse(JSON.stringify(HISTORY)) as EventEnvelope[];
    expect(store.all()).toEqual(written);
    orders.get('A-101');
    orders.readStream('A-100');
    revenueByDay(store);
    expect(store.all()).toEqual(written);
    orders.cancel('A-101', 'customer asked');
    const after = store.all();
    expect(after).toHaveLength(4);
    expect(after.slice(0, 3)).toEqual(written);
    expect(after[3]).toMatchObject({ stream: 'order-A-101', seq: 2, position: 4, type: 'OrderCancelled', version: 1 });
    const again = new OrderService(store);
    expect(again.get('A-101').status).toBe('cancelled');
    expect(store.all().slice(0, 3)).toEqual(written);
  });
});

describe('read models across currencies', () => {
  it('reports each day’s revenue per currency, sorted by day and then currency', () => {
    const { store, orders } = shop(true);
    orders.place('U-1', 'cy', [{ sku: 'CAP', qty: 1, unitPrice: '22.99' }], 'USD');
    orders.place('G-1', 'di', [{ sku: 'TEE', qty: 1, unitPrice: '10.00' }], 'GBP');
    orders.place('E-2', 'ed', [{ sku: 'PIN', qty: 1, unitPrice: '1.00' }]);
    expect(revenueByDay(store)).toEqual([
      { day: '2025-11-02', currency: 'EUR', totalMinor: 4115 },
      { day: '2026-10-19', currency: 'EUR', totalMinor: 100 },
      { day: '2026-10-19', currency: 'GBP', totalMinor: 1000 },
      { day: '2026-10-19', currency: 'USD', totalMinor: 2299 },
    ]);
  });

  it('gives a customer’s orders their currency', () => {
    const { store, orders } = shop(true);
    orders.place('U-2', 'ada', [{ sku: 'MUG', qty: 1, unitPrice: '6.00' }], 'USD');
    expect(customerOrders(store, 'ada')).toMatchObject([
      { orderId: 'A-100', currency: 'EUR', status: 'shipped', totalMinor: 1275 },
      { orderId: 'U-2', currency: 'USD', status: 'placed', totalMinor: 600 },
    ]);
  });

  it('still refuses an event of a version that never existed', () => {
    const { store, orders } = shop(true);
    store.load([
      {
        stream: 'order-Z-1',
        seq: 1,
        position: 4,
        type: 'OrderPlaced',
        version: 3,
        at: '2026-01-01T00:00:00.000Z',
        data: '{}',
      },
    ]);
    expect(code(() => orders.get('Z-1'))).toBe('invalid_event');
  });
});
