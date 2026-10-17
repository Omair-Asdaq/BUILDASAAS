import { describe, expect, it } from 'vitest';

import { MINUTE, ManualClock } from './clock.js';
import { InventoryError } from './errors.js';
import { renderSummary } from './report.js';
import { InventoryService } from './service.js';

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof InventoryError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected an InventoryError');
}

/** Two products in stock: 10 tees (reorder at 3) and 4 mugs (reorder at 2). */
function shop(clock = new ManualClock(1_000_000)): InventoryService {
  const service = new InventoryService({ clock });
  service.addProduct('TEE-001', 'Tee', 3);
  service.addProduct('MUG-001', 'Mug', 2);
  service.receive('TEE-001', 10);
  service.receive('MUG-001', 4);
  return service;
}

describe('stock', () => {
  it('counts what is available as on hand minus reserved', () => {
    const service = shop();
    service.reserve([{ sku: 'TEE-001', quantity: 4 }]);
    expect(service.stock.level('TEE-001')).toEqual({ sku: 'TEE-001', onHand: 10, reserved: 4, available: 6 });
    expect(service.available('TEE-001')).toBe(6);
  });

  it('refuses a correction that would leave less on hand than is reserved', () => {
    const service = shop();
    service.reserve([{ sku: 'MUG-001', quantity: 3 }]);
    expect(refusal(() => service.adjust('MUG-001', -2, 'broken'))).toBe('insufficient_stock');
    expect(service.adjust('MUG-001', -1, 'broken').onHand).toBe(3);
  });

  it('refuses a SKU or a quantity that is not one', () => {
    const service = shop();
    expect(refusal(() => service.addProduct('tee', 'Tee'))).toBe('invalid_sku');
    expect(refusal(() => service.receive('TEE-001', 2.5))).toBe('invalid_quantity');
    expect(refusal(() => service.receive('CAP-001', 1))).toBe('unknown_sku');
  });
});

describe('reservations', () => {
  it('merge lines per SKU and sort them', () => {
    const service = shop();
    const reservation = service.reserve([
      { sku: 'TEE-001', quantity: 1 },
      { sku: 'MUG-001', quantity: 1 },
      { sku: 'TEE-001', quantity: 2 },
    ]);
    expect(reservation.lines).toEqual([
      { sku: 'MUG-001', quantity: 1 },
      { sku: 'TEE-001', quantity: 3 },
    ]);
    expect(reservation).toMatchObject({ id: 'res_1', status: 'held', createdAt: 1_000_000, closedAt: null });
  });

  it('take every line or none', () => {
    const service = shop();
    expect(
      refusal(() =>
        service.reserve([
          { sku: 'TEE-001', quantity: 2 },
          { sku: 'MUG-001', quantity: 5 },
        ]),
      ),
    ).toBe('insufficient_stock');
    expect(service.available('TEE-001')).toBe(10);
    expect(service.reservations.all()).toEqual([]);
  });

  it('give their stock back when released, once', () => {
    const service = shop();
    const reservation = service.reserve([{ sku: 'MUG-001', quantity: 4 }]);
    expect(service.available('MUG-001')).toBe(0);
    service.release(reservation.id);
    expect(service.available('MUG-001')).toBe(4);
    expect(refusal(() => service.release(reservation.id))).toBe('reservation_closed');
    expect(refusal(() => service.release('res_404'))).toBe('unknown_reservation');
  });
});

describe('orders', () => {
  it('ship a reservation out of the warehouse', () => {
    const clock = new ManualClock(1_000_000);
    const service = shop(clock);
    const reservation = service.reserve([{ sku: 'TEE-001', quantity: 3 }]);
    clock.advance(5 * MINUTE);
    const order = service.placeOrder(reservation.id);
    expect(order).toEqual({
      id: 'ord_1',
      reservationId: reservation.id,
      lines: [{ sku: 'TEE-001', quantity: 3 }],
      placedAt: 1_300_000,
    });
    expect(service.stock.level('TEE-001')).toEqual({ sku: 'TEE-001', onHand: 7, reserved: 0, available: 7 });
    expect(service.reservation(reservation.id)).toMatchObject({ status: 'ordered', closedAt: 1_300_000 });
    expect(refusal(() => service.placeOrder(reservation.id))).toBe('reservation_closed');
  });

  it('add up the units sold', () => {
    const service = shop();
    service.placeOrder(service.reserve([{ sku: 'TEE-001', quantity: 2 }]).id);
    service.placeOrder(service.reserve([{ sku: 'TEE-001', quantity: 1 }, { sku: 'MUG-001', quantity: 1 }]).id);
    expect(service.orders.unitsSold()).toEqual([
      { sku: 'MUG-001', quantity: 1 },
      { sku: 'TEE-001', quantity: 3 },
    ]);
  });
});

describe('reports and events', () => {
  it('report what is low on stock, counting what carts hold', () => {
    const service = shop();
    service.reserve([{ sku: 'TEE-001', quantity: 7 }]);
    expect(service.lowStock()).toEqual([{ sku: 'TEE-001', name: 'Tee', available: 3, reorderLevel: 3 }]);
    service.reserve([{ sku: 'MUG-001', quantity: 2 }]);
    expect(service.lowStock().map((row) => row.sku)).toEqual(['MUG-001', 'TEE-001']);
  });

  it('plan a restock for what is low, counting what carts hold', () => {
    const service = shop();
    service.reserve([{ sku: 'TEE-001', quantity: 8 }]);
    expect(service.restockPlan()).toEqual([{ sku: 'TEE-001', available: 2, order: 4 }]);
    expect(service.restockPlan(3)).toEqual([{ sku: 'TEE-001', available: 2, order: 7 }]);
  });

  it('list the physical movements of a SKU with the balance after each', () => {
    const service = shop();
    service.adjust('TEE-001', -1, 'damaged');
    service.placeOrder(service.reserve([{ sku: 'TEE-001', quantity: 4 }]).id);
    service.reserve([{ sku: 'TEE-001', quantity: 2 }]);
    expect(service.movements('TEE-001').map((movement) => [movement.kind, movement.quantity, movement.balance, movement.note])).toEqual([
      ['in', 10, 10, 'received'],
      ['correction', -1, 9, 'damaged'],
      ['out', -4, 5, 'order ord_1'],
    ]);
  });

  it('render the summary as a table', () => {
    const service = shop();
    service.reserve([{ sku: 'MUG-001', quantity: 1 }]);
    expect(renderSummary(service.summary())).toBe(
      [
        'SKU           on hand  reserved  available',
        'MUG-001             4         1          3',
        'TEE-001            10         0         10',
      ].join('\n'),
    );
  });

  it('record every change with the time it happened', () => {
    const clock = new ManualClock(0);
    const service = shop(clock);
    clock.advance(MINUTE);
    const reservation = service.reserve([{ sku: 'TEE-001', quantity: 1 }]);
    clock.advance(MINUTE);
    service.release(reservation.id);
    expect(service.events.all().map((event) => [event.type, event.at])).toEqual([
      ['received', 0],
      ['received', 0],
      ['reserved', MINUTE],
      ['released', 2 * MINUTE],
    ]);
  });
});
