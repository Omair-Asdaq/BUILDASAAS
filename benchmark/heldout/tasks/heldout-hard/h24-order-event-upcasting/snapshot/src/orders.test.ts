import { describe, expect, it } from 'vitest';

import { fold } from './aggregate.js';
import { decode, encode } from './codec.js';
import { StoreError } from './errors.js';
import type { EventEnvelope } from './events.js';
import { formatMajor, parseMajor } from './money.js';
import { OrderService } from './orders.js';
import { customerOrders, openOrders, revenueByDay } from './projections.js';
import { renderPickList, skuDemand } from './report.js';
import { EventStore } from './store.js';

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

/** A clock that reads whatever `now.at` is set to. */
function shop(start = '2026-10-19T08:00:00.000Z') {
  const now = { at: start };
  const store = new EventStore(() => new Date(now.at));
  return { now, store, orders: new OrderService(store) };
}

const MUGS = [{ sku: 'MUG', qty: 3, unitPrice: '4.25' }];

/** A backup of a store, as the application would have written it. */
const BACKUP: EventEnvelope[] = [
  {
    stream: 'order-B-1',
    seq: 1,
    position: 1,
    type: 'OrderPlaced',
    version: 1,
    at: '2025-06-01T10:00:00.000Z',
    data: JSON.stringify({ orderId: 'B-1', customer: 'zoe', lines: [{ sku: 'CAP', qty: 2, unitPrice: '9.99' }], total: '19.98' }),
  },
  {
    stream: 'order-B-1',
    seq: 2,
    position: 2,
    type: 'OrderShipped',
    version: 1,
    at: '2025-06-02T10:00:00.000Z',
    data: JSON.stringify({ orderId: 'B-1', carrier: 'ups' }),
  },
];

describe('money', () => {
  it('reads and writes amounts with exactly two decimals', () => {
    expect(parseMajor('12.50')).toBe(1250);
    expect(parseMajor('0.05')).toBe(5);
    expect(parseMajor('1000.00')).toBe(100_000);
    for (const bad of ['12.5', '-1.00', '1,00', '', '1.005']) {
      expect(code(() => parseMajor(bad)), bad).toBe('invalid_input');
    }
    expect(formatMajor(1275)).toBe('12.75');
    expect(formatMajor(5)).toBe('0.05');
  });
});

describe('placing, shipping and cancelling', () => {
  it('places an order and folds its state', () => {
    const { orders } = shop();
    const state = orders.place('A-1', ' ada ', MUGS);
    expect(state).toMatchObject({
      orderId: 'A-1',
      customer: 'ada',
      status: 'placed',
      totalMinor: 1275,
      carrier: null,
      seq: 1,
    });
    expect(state.lines).toEqual([{ sku: 'MUG', qty: 3, unitPriceMinor: 425 }]);
    expect(orders.get('A-1').totalMinor).toBe(1275);
  });

  it('refuses a bad order and appends nothing', () => {
    const { store, orders } = shop();
    orders.place('A-1', 'ada', MUGS);
    expect(code(() => orders.place('a1', 'ada', MUGS))).toBe('invalid_input');
    expect(code(() => orders.place('A-2', ' ', MUGS))).toBe('invalid_input');
    expect(code(() => orders.place('A-2', 'ada', []))).toBe('invalid_input');
    expect(code(() => orders.place('A-2', 'ada', [{ sku: 'MUG', qty: 0, unitPrice: '4.25' }]))).toBe('invalid_input');
    expect(code(() => orders.place('A-2', 'ada', [{ sku: 'MUG', qty: 1, unitPrice: '4.2' }]))).toBe('invalid_input');
    expect(code(() => orders.place('A-1', 'ada', MUGS))).toBe('duplicate');
    expect(store.all()).toHaveLength(1);
  });

  it('ships or cancels a placed order, and nothing after that', () => {
    const { orders } = shop();
    orders.place('A-1', 'ada', MUGS);
    orders.place('A-2', 'bob', MUGS);
    expect(orders.ship('A-1', 'dhl')).toMatchObject({ status: 'shipped', carrier: 'dhl', seq: 2 });
    expect(code(() => orders.cancel('A-1', 'too late'))).toBe('invalid_state');
    expect(orders.cancel('A-2', 'changed mind')).toMatchObject({ status: 'cancelled', cancelReason: 'changed mind' });
    expect(code(() => orders.ship('A-2', 'dhl'))).toBe('invalid_state');
    expect(code(() => orders.ship('A-9', 'dhl'))).toBe('not_found');
  });
});

describe('the event store', () => {
  it('numbers events in their stream and in the store', () => {
    const { store, orders } = shop();
    orders.place('A-1', 'ada', MUGS);
    orders.place('A-2', 'bob', MUGS);
    orders.ship('A-1', 'dhl');
    expect(store.all().map((event) => [event.stream, event.seq, event.position])).toEqual([
      ['order-A-1', 1, 1],
      ['order-A-2', 1, 2],
      ['order-A-1', 2, 3],
    ]);
    expect(orders.readStream('A-1').map((event) => event.type)).toEqual(['OrderPlaced', 'OrderShipped']);
  });

  it('refuses an append made against an older state of the stream', () => {
    const { store, orders } = shop();
    orders.place('A-1', 'ada', MUGS);
    const event = encode({ type: 'OrderShipped', version: 1, orderId: 'A-1', carrier: 'ups' });
    expect(code(() => store.append('order-A-1', 0, [event]))).toBe('concurrency');
    expect(store.append('order-A-1', 1, [event])[0]).toMatchObject({ seq: 2, position: 2 });
  });

  it('hands out copies, never its own records', () => {
    const { store, orders } = shop();
    orders.place('A-1', 'ada', MUGS);
    (store.all()[0] as { data: string }).data = 'tampered';
    expect(orders.get('A-1').totalMinor).toBe(1275);
  });

  it('restores a backup exactly as written, and refuses one that does not follow on', () => {
    const { store, orders } = shop();
    store.load(BACKUP);
    expect(orders.get('B-1')).toMatchObject({ status: 'shipped', carrier: 'ups', totalMinor: 1998 });
    expect(code(() => store.load(BACKUP))).toBe('invalid_event');
    expect(store.all()).toHaveLength(2);
  });

  it('reads only the events it knows, in the shape each must have', () => {
    const envelope = (type: string, version: number, data: string): EventEnvelope => ({
      stream: 'order-X-1',
      seq: 1,
      position: 1,
      type,
      version,
      at: '2026-01-01T00:00:00.000Z',
      data,
    });
    const shipped = encode({ type: 'OrderShipped', version: 1, orderId: 'X-1', carrier: 'ups' });
    expect(decode(envelope(shipped.type, shipped.version, shipped.data))).toEqual({
      type: 'OrderShipped',
      version: 1,
      orderId: 'X-1',
      carrier: 'ups',
    });
    expect(code(() => decode(envelope('OrderPlaced', 9, '{}')))).toBe('invalid_event');
    expect(code(() => decode(envelope('OrderShipped', 1, 'not json')))).toBe('invalid_event');
    expect(code(() => decode(envelope('OrderShipped', 1, '{"orderId":"X-1"}')))).toBe('invalid_event');
  });

  it('refuses a stream whose first event is not the order being placed', () => {
    expect(code(() => fold([{ type: 'OrderShipped', version: 1, orderId: 'X-1', carrier: 'ups' }]))).toBe(
      'invalid_event',
    );
    expect(fold([])).toBeNull();
  });
});

describe('projections and the pick list', () => {
  it('reports revenue per day, cancelled orders left out', () => {
    const { now, store, orders } = shop('2026-10-18T09:00:00.000Z');
    orders.place('A-1', 'ada', MUGS);
    orders.place('A-2', 'bob', [{ sku: 'TEE', qty: 1, unitPrice: '19.90' }]);
    now.at = '2026-10-19T09:00:00.000Z';
    orders.place('A-3', 'ada', MUGS);
    orders.cancel('A-2', 'changed mind');
    expect(revenueByDay(store)).toMatchObject([
      { day: '2026-10-18', totalMinor: 1275 },
      { day: '2026-10-19', totalMinor: 1275 },
    ]);
  });

  it('lists a customer’s orders oldest first, and the orders still to ship', () => {
    const { now, store, orders } = shop('2026-10-18T09:00:00.000Z');
    orders.place('A-2', 'ada', MUGS);
    now.at = '2026-10-19T09:00:00.000Z';
    orders.place('A-1', 'ada', MUGS);
    orders.place('A-3', 'bob', MUGS);
    orders.ship('A-2', 'dhl');
    expect(customerOrders(store, 'ada')).toMatchObject([
      { orderId: 'A-2', status: 'shipped', placedOn: '2026-10-18' },
      { orderId: 'A-1', status: 'placed', placedOn: '2026-10-19' },
    ]);
    expect(openOrders(store)).toEqual(['A-1', 'A-3']);
  });

  it('picks the open orders’ lines and sums the demand per sku', () => {
    const { store, orders } = shop();
    orders.place('A-1', 'ada', [
      { sku: 'TEE', qty: 1, unitPrice: '19.90' },
      { sku: 'MUG', qty: 2, unitPrice: '4.25' },
    ]);
    orders.place('A-2', 'bob', MUGS);
    expect(skuDemand(store)).toEqual([
      { sku: 'MUG', qty: 5 },
      { sku: 'TEE', qty: 1 },
    ]);
    expect(renderPickList(store).split('\n')).toHaveLength(4);
    expect(renderPickList(new EventStore())).toBe('Nothing to pick.');
  });
});
