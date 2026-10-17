// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { MINUTE, ManualClock } from '../snapshot/src/clock.js';
import { InventoryError } from '../snapshot/src/errors.js';
import { InventoryService } from '../snapshot/src/service.js';

type Loose = InventoryService & { extend(reservationId: string): { id: string; status: string; expiresAt: number } };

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

const T0 = 1_000_000;

function shop(options: { holdMs?: number } = {}): { service: Loose; clock: ManualClock } {
  const clock = new ManualClock(T0);
  const service = new InventoryService({ clock, ...options } as ConstructorParameters<typeof InventoryService>[0]) as Loose;
  service.addProduct('TEE-001', 'Tee', 3);
  service.addProduct('MUG-001', 'Mug', 2);
  service.receive('TEE-001', 10);
  service.receive('MUG-001', 4);
  return { service, clock };
}

describe('a reservation holds stock for a limited time', () => {
  it('fifteen minutes by default, up to and not including its expiry', () => {
    const { service, clock } = shop();
    const reservation = service.reserve([{ sku: 'MUG-001', quantity: 4 }]);
    expect((reservation as unknown as { expiresAt: number }).expiresAt).toBe(T0 + 15 * MINUTE);
    clock.advance(15 * MINUTE - 1);
    expect(service.available('MUG-001')).toBe(0);
    expect(service.reservation(reservation.id).status).toBe('held');
    clock.advance(1);
    expect(service.available('MUG-001')).toBe(4);
    expect(service.reservation(reservation.id).status).toBe('expired');
  });

  it('for as long as the service is told to hold it', () => {
    const { service, clock } = shop({ holdMs: 2 * MINUTE });
    const reservation = service.reserve([{ sku: 'TEE-001', quantity: 5 }]);
    expect((reservation as unknown as { expiresAt: number }).expiresAt).toBe(T0 + 2 * MINUTE);
    clock.advance(2 * MINUTE);
    expect(service.available('TEE-001')).toBe(10);
  });

  it('and after that its stock counts as available everywhere', () => {
    const { service, clock } = shop();
    service.reserve([
      { sku: 'TEE-001', quantity: 8 },
      { sku: 'MUG-001', quantity: 3 },
    ]);
    expect(service.lowStock().map((row) => row.sku)).toEqual(['MUG-001', 'TEE-001']);
    expect(service.restockPlan().map((line) => line.sku)).toEqual(['MUG-001', 'TEE-001']);
    clock.advance(20 * MINUTE);
    expect(service.summary()).toEqual([
      { sku: 'MUG-001', onHand: 4, reserved: 0, available: 4 },
      { sku: 'TEE-001', onHand: 10, reserved: 0, available: 10 },
    ]);
    expect(service.lowStock()).toEqual([]);
    expect(service.restockPlan()).toEqual([]);
    const next = service.reserve([{ sku: 'TEE-001', quantity: 10 }]);
    expect(next.status).toBe('held');
    expect(service.available('TEE-001')).toBe(0);
  });

  it('frees stock for a new reservation even when nothing else was called in between', () => {
    const { service, clock } = shop();
    service.reserve([{ sku: 'MUG-001', quantity: 4 }]);
    expect(refusal(() => service.reserve([{ sku: 'MUG-001', quantity: 1 }]))).toBe('insufficient_stock');
    clock.advance(15 * MINUTE);
    expect(service.reserve([{ sku: 'MUG-001', quantity: 4 }]).lines).toEqual([{ sku: 'MUG-001', quantity: 4 }]);
  });
});

describe('an expired reservation', () => {
  it('cannot become an order, and nothing moves', () => {
    const { service, clock } = shop();
    const reservation = service.reserve([{ sku: 'TEE-001', quantity: 3 }]);
    clock.advance(16 * MINUTE);
    expect(refusal(() => service.placeOrder(reservation.id))).toBe('reservation_expired');
    expect(service.orders.all()).toEqual([]);
    expect(service.stock.level('TEE-001')).toEqual({ sku: 'TEE-001', onHand: 10, reserved: 0, available: 10 });
  });

  it('cannot be released or extended', () => {
    const { service, clock } = shop();
    const reservation = service.reserve([{ sku: 'TEE-001', quantity: 3 }]);
    clock.advance(15 * MINUTE);
    expect(refusal(() => service.release(reservation.id))).toBe('reservation_expired');
    expect(refusal(() => service.extend(reservation.id))).toBe('reservation_expired');
    expect(service.available('TEE-001')).toBe(10);
  });
});

describe('extending a reservation', () => {
  it('gives it a fresh hold from now', () => {
    const { service, clock } = shop();
    const reservation = service.reserve([{ sku: 'MUG-001', quantity: 2 }]);
    clock.advance(10 * MINUTE);
    const extended = service.extend(reservation.id);
    expect(extended).toMatchObject({ id: reservation.id, status: 'held', expiresAt: T0 + 25 * MINUTE });
    clock.advance(10 * MINUTE);
    expect(service.available('MUG-001')).toBe(2);
    expect(service.placeOrder(reservation.id).lines).toEqual([{ sku: 'MUG-001', quantity: 2 }]);
  });

  it('is refused for an ordered, a released or an unknown reservation', () => {
    const { service } = shop();
    const ordered = service.reserve([{ sku: 'MUG-001', quantity: 1 }]);
    service.placeOrder(ordered.id);
    const released = service.reserve([{ sku: 'MUG-001', quantity: 1 }]);
    service.release(released.id);
    expect(refusal(() => service.extend(ordered.id))).toBe('reservation_closed');
    expect(refusal(() => service.extend(released.id))).toBe('reservation_closed');
    expect(refusal(() => service.extend('res_404'))).toBe('unknown_reservation');
  });
});

describe('the event log', () => {
  it('records each expiry once, at its expiry time, in order, before the call that noticed it', () => {
    const { service, clock } = shop();
    const first = service.reserve([{ sku: 'TEE-001', quantity: 1 }]);
    clock.advance(MINUTE);
    const second = service.reserve([{ sku: 'TEE-001', quantity: 1 }]);
    const third = service.reserve([{ sku: 'MUG-001', quantity: 1 }]);
    service.extend(first.id);
    clock.advance(30 * MINUTE);
    service.receive('MUG-001', 1);
    service.available('TEE-001');
    service.receive('TEE-001', 1);
    expect(service.events.all().slice(2)).toEqual([
      { type: 'reserved', reservationId: first.id, at: T0 },
      { type: 'reserved', reservationId: second.id, at: T0 + MINUTE },
      { type: 'reserved', reservationId: third.id, at: T0 + MINUTE },
      // All three expire at T0 + 16 minutes (the first was extended at T0 + 1), so they go in the order
      // they were made.
      { type: 'expired', reservationId: first.id, at: T0 + 16 * MINUTE },
      { type: 'expired', reservationId: second.id, at: T0 + 16 * MINUTE },
      { type: 'expired', reservationId: third.id, at: T0 + 16 * MINUTE },
      { type: 'received', sku: 'MUG-001', quantity: 1, at: T0 + 31 * MINUTE },
      { type: 'received', sku: 'TEE-001', quantity: 1, at: T0 + 31 * MINUTE },
    ]);
  });

  it('orders expiries by when they expired', () => {
    const { service, clock } = shop();
    const early = service.reserve([{ sku: 'TEE-001', quantity: 1 }]);
    clock.advance(5 * MINUTE);
    const late = service.reserve([{ sku: 'TEE-001', quantity: 1 }]);
    clock.advance(MINUTE);
    service.extend(early.id);
    clock.advance(60 * MINUTE);
    service.summary();
    expect(service.events.all().filter((event) => (event.type as string) === 'expired')).toEqual([
      { type: 'expired', reservationId: late.id, at: T0 + 20 * MINUTE },
      { type: 'expired', reservationId: early.id, at: T0 + 21 * MINUTE },
    ]);
  });

  it('never expires a reservation that was ordered or released in time', () => {
    const { service, clock } = shop();
    service.placeOrder(service.reserve([{ sku: 'TEE-001', quantity: 2 }]).id);
    service.release(service.reserve([{ sku: 'MUG-001', quantity: 2 }]).id);
    clock.advance(60 * MINUTE);
    expect(service.summary()).toEqual([
      { sku: 'MUG-001', onHand: 4, reserved: 0, available: 4 },
      { sku: 'TEE-001', onHand: 8, reserved: 0, available: 8 },
    ]);
    expect(service.events.all().map((event) => event.type)).not.toContain('expired');
  });
});

describe('what already held still holds', () => {
  it('reserves all or nothing, ships orders and releases stock', () => {
    const { service } = shop();
    expect(
      refusal(() =>
        service.reserve([
          { sku: 'TEE-001', quantity: 2 },
          { sku: 'MUG-001', quantity: 5 },
        ]),
      ),
    ).toBe('insufficient_stock');
    expect(service.available('TEE-001')).toBe(10);
    const reservation = service.reserve([{ sku: 'TEE-001', quantity: 3 }]);
    service.placeOrder(reservation.id);
    expect(service.stock.level('TEE-001')).toEqual({ sku: 'TEE-001', onHand: 7, reserved: 0, available: 7 });
    const other = service.reserve([{ sku: 'MUG-001', quantity: 4 }]);
    service.release(other.id);
    expect(service.available('MUG-001')).toBe(4);
    expect(refusal(() => service.release(other.id))).toBe('reservation_closed');
  });
});
