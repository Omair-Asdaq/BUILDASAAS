// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { allocateAll, allocateOrder, availableToPromise, execute, pickList, reallocate, recordCount, startCount } from '../snapshot/src/index.js';
import type { AllocationResult, Inventory } from '../snapshot/src/index.js';
import { order, put, reserved, world } from '../snapshot/src/testing/fixtures.js';

function statuses(results: readonly AllocationResult[]): string[] {
  return results.map((result) => `${result.order} ${result.status}`);
}

/** WIDGET (case 12) lot R000001 split between the case-pick C-01-01-1 and the each-pick A-01-01-1. */
function widgets(inCases: number, inEaches: number): Inventory {
  const inventory = world();
  put(inventory, 'DOCK-1', 'WIDGET', inCases + inEaches);
  if (inCases > 0) {
    inventory.move({ sku: 'WIDGET', lot: 'R000001', from: 'DOCK-1', to: 'C-01-01-1', quantity: inCases, date: '2026-01-05' });
  }
  if (inEaches > 0) {
    inventory.move({ sku: 'WIDGET', lot: 'R000001', from: 'DOCK-1', to: 'A-01-01-1', quantity: inEaches, date: '2026-01-05' });
  }
  return inventory;
}

describe('rotation', () => {
  it('takes the earliest-expiring lot first, wherever it lies in the walk', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'MILK', 6, { lot: 'LATE', expiry: '2026-02-10' });
    put(inventory, 'A-01-02-1', 'MILK', 6, { lot: 'SOON', expiry: '2026-01-25' });
    order(inventory, 'O1', [['MILK', 8]]);
    allocateOrder(inventory, 'O1');
    expect(reserved(inventory, 'O1')).toEqual(['A-01-02-1 MILK SOON 6', 'A-01-01-1 MILK LATE 2']);
  });

  it('takes the oldest receipt first for lots without expiry, after lots with one', () => {
    const inventory = world();
    put(inventory, 'A-01-02-1', 'BOLT', 5, { date: '2026-01-01' });
    put(inventory, 'A-01-01-1', 'BOLT', 5, { date: '2026-01-03' });
    put(inventory, 'R-02-01-1', 'BOLT', 2, { lot: 'DATED', expiry: '2026-06-01', date: '2026-01-04' });
    order(inventory, 'O1', [['BOLT', 9]]);
    allocateOrder(inventory, 'O1');
    expect(reserved(inventory, 'O1')).toEqual(['R-02-01-1 BOLT DATED 2', 'A-01-02-1 BOLT R000001 5', 'A-01-01-1 BOLT R000002 2']);
  });
});

describe('eligibility', () => {
  it('honours the customer minimum shelf life and never sends a lot expiring by the ship date', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'MILK', 6, { lot: 'M1', expiry: '2026-01-15' });
    put(inventory, 'A-01-02-1', 'MILK', 6, { lot: 'M2', expiry: '2026-01-30' });
    order(inventory, 'FRESH1', [['MILK', 4]], { customer: 'FRESH' });
    order(inventory, 'ACME1', [['MILK', 4]]);
    order(inventory, 'LATE1', [['MILK', 2]], { shipDate: '2026-01-15' });
    allocateOrder(inventory, 'FRESH1');
    allocateOrder(inventory, 'ACME1');
    allocateOrder(inventory, 'LATE1');
    expect(reserved(inventory, 'FRESH1')).toEqual(['A-01-02-1 MILK M2 4']);
    expect(reserved(inventory, 'ACME1')).toEqual(['A-01-01-1 MILK M1 4']);
    expect(reserved(inventory, 'LATE1')).toEqual(['A-01-02-1 MILK M2 2']);
  });

  it('leaves out held lots, blocked locations and quarantine', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 5, { date: '2026-01-01' });
    put(inventory, 'QA-1', 'BOLT', 5, { date: '2026-01-01' });
    put(inventory, 'A-01-02-1', 'BOLT', 5, { lot: 'HELD', date: '2026-01-01' });
    put(inventory, 'R-02-01-1', 'BOLT', 5, { date: '2026-01-02' });
    inventory.lots.hold('BOLT', 'HELD', 'recall');
    inventory.location('A-01-01-1').blocked = true;
    order(inventory, 'O1', [['BOLT', 7]]);
    expect(allocateOrder(inventory, 'O1')).toMatchObject({ status: 'partially-allocated', lines: [{ requested: 7, allocated: 5, backordered: 2 }] });
    expect(reserved(inventory, 'O1')).toEqual(['R-02-01-1 BOLT R000003 5']);
  });
});

describe('packs', () => {
  it('takes whole cases from case-pick locations, then eaches from each-pick ones', () => {
    const inventory = widgets(36, 24);
    order(inventory, 'O1', [['WIDGET', 30]]);
    allocateOrder(inventory, 'O1');
    expect(reserved(inventory, 'O1')).toEqual(['C-01-01-1 WIDGET R000001 24', 'A-01-01-1 WIDGET R000001 6']);
    expect(pickList(inventory)).toMatchObject([
      { location: 'A-01-01-1', quantity: 6, cases: 0, eaches: 6 },
      { location: 'C-01-01-1', quantity: 24, cases: 2, eaches: 0 },
    ]);
  });

  it('picks less than a case by the each, and opens cases only when it must', () => {
    const small = widgets(36, 24);
    order(small, 'O1', [['WIDGET', 5]]);
    allocateOrder(small, 'O1');
    expect(reserved(small, 'O1')).toEqual(['A-01-01-1 WIDGET R000001 5']);
    const big = widgets(36, 24);
    order(big, 'O1', [['WIDGET', 40]]);
    allocateOrder(big, 'O1');
    expect(reserved(big, 'O1')).toEqual(['C-01-01-1 WIDGET R000001 36', 'A-01-01-1 WIDGET R000001 4']);
    const cases = widgets(36, 0);
    order(cases, 'O1', [['WIDGET', 5]]);
    allocateOrder(cases, 'O1');
    expect(reserved(cases, 'O1')).toEqual(['C-01-01-1 WIDGET R000001 5']);
    const eaches = widgets(12, 3);
    order(eaches, 'O1', [['WIDGET', 14]]);
    allocateOrder(eaches, 'O1');
    expect(reserved(eaches, 'O1')).toEqual(['C-01-01-1 WIDGET R000001 12', 'A-01-01-1 WIDGET R000001 2']);
  });
});

describe('batches', () => {
  it('allocates by priority, then order date, then id', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 10);
    order(inventory, 'O1', [['BOLT', 8]], { priority: 5, orderedAt: '2026-01-01' });
    order(inventory, 'O2', [['BOLT', 8]], { priority: 1, orderedAt: '2026-01-05' });
    order(inventory, 'O3', [['BOLT', 5]], { priority: 1, orderedAt: '2026-01-02' });
    const first = allocateAll(inventory);
    expect(statuses(first)).toEqual(['O3 allocated', 'O2 partially-allocated', 'O1 backordered']);
    expect(first[1]?.lines).toMatchObject([{ requested: 8, allocated: 5, backordered: 3 }]);
    put(inventory, 'A-01-02-1', 'BOLT', 5);
    const second = allocateAll(inventory);
    expect(statuses(second)).toEqual(['O2 allocated', 'O1 partially-allocated']);
    expect(second[0]?.lines).toMatchObject([{ requested: 8, allocated: 8, backordered: 0 }]);
    expect(second[1]?.lines).toMatchObject([{ requested: 8, allocated: 2, backordered: 6 }]);
  });

  it('orders a given list the same way', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 4);
    order(inventory, 'OB', [['BOLT', 4]], { priority: 3 });
    order(inventory, 'OA', [['BOLT', 4]], { priority: 3 });
    order(inventory, 'OC', [['BOLT', 4]], { priority: 2 });
    expect(statuses(allocateAll(inventory, ['OA', 'OB']))).toEqual(['OA allocated', 'OB backordered']);
    expect(statuses(allocateAll(inventory, ['OB', 'OC', 'OA']))).toEqual(['OC backordered', 'OB backordered']);
  });

  it('reserves nothing for a ship-complete order it cannot fill, leaving the stock for the next', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 10);
    put(inventory, 'A-01-02-1', 'WIDGET', 1);
    order(inventory, 'O1', [['BOLT', 6], ['WIDGET', 2]], { priority: 1, shipComplete: true });
    order(inventory, 'O2', [['BOLT', 8]], { priority: 2 });
    const results = allocateAll(inventory);
    expect(statuses(results)).toEqual(['O1 backordered', 'O2 allocated']);
    expect(results[0]?.lines).toMatchObject([
      { requested: 6, allocated: 0, backordered: 6 },
      { requested: 2, allocated: 0, backordered: 2 },
    ]);
    expect(reserved(inventory, 'O1')).toEqual([]);
    expect(reserved(inventory, 'O2')).toEqual(['A-01-01-1 BOLT R000001 8']);
  });
});

describe('warehouses', () => {
  it('splits across warehouses in priority order only when allowed', () => {
    const inventory = world();
    inventory.addWarehouse({ code: 'W3', priority: 1 });
    inventory.addLocation({ code: 'F-01-01-1', warehouse: 'W3', kind: 'pick-face' });
    put(inventory, 'A-01-01-1', 'BOLT', 4);
    put(inventory, 'D-01-01-1', 'BOLT', 10);
    put(inventory, 'F-01-01-1', 'BOLT', 3);
    order(inventory, 'O1', [['BOLT', 9]], { allowSplit: true });
    expect(allocateOrder(inventory, 'O1').status).toBe('allocated');
    expect(reserved(inventory, 'O1')).toEqual(['A-01-01-1 BOLT R000001 4', 'F-01-01-1 BOLT R000003 3', 'D-01-01-1 BOLT R000002 2']);
    expect(inventory.reservations.forOrder('O1').map((reservation) => reservation.warehouse)).toEqual(['W1', 'W3', 'W2']);
    order(inventory, 'O2', [['BOLT', 5]]);
    expect(allocateOrder(inventory, 'O2').status).toBe('backordered');
  });
});

describe('shortages and reallocation', () => {
  it('releases the lowest-priority reservations when stock is found missing', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 10);
    order(inventory, 'O1', [['BOLT', 5]], { priority: 1 });
    order(inventory, 'O2', [['BOLT', 3]], { priority: 5, orderedAt: '2026-01-01' });
    order(inventory, 'O3', [['BOLT', 2]], { priority: 5, orderedAt: '2026-01-02' });
    allocateAll(inventory);
    const result = inventory.adjust({ sku: 'BOLT', lot: 'R000001', location: 'A-01-01-1', delta: -4, date: '2026-01-11', reason: 'damaged' });
    expect(result.released.map((reservation) => [reservation.order, reservation.quantity])).toEqual([
      ['O3', 2],
      ['O2', 3],
    ]);
    expect(reserved(inventory, 'O2')).toEqual(['A-01-01-1 BOLT R000001 1']);
    expect(reserved(inventory, 'O3')).toEqual([]);
    expect(inventory.orders.get('O1').status).toBe('allocated');
    expect(inventory.orders.get('O2').status).toBe('partially-allocated');
    expect(inventory.orders.get('O3').status).toBe('backordered');
  });

  it('releases reservations when a cycle count comes up short', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 6);
    order(inventory, 'O1', [['BOLT', 6]]);
    allocateOrder(inventory, 'O1');
    const sheet = startCount(inventory, 'A-01-01-1', '2026-01-11');
    const result = recordCount(inventory, sheet, [{ sku: 'BOLT', lot: 'R000001', quantity: 4 }], '2026-01-11');
    expect(result.released.map((reservation) => reservation.quantity)).toEqual([6]);
    expect(reserved(inventory, 'O1')).toEqual(['A-01-01-1 BOLT R000001 4']);
    expect(inventory.orders.get('O1').status).toBe('partially-allocated');
  });

  it('reallocates an order by the rules', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'MILK', 6, { lot: 'M1', expiry: '2026-01-20' });
    put(inventory, 'A-01-02-1', 'MILK', 6, { lot: 'M2', expiry: '2026-01-25' });
    order(inventory, 'O1', [['MILK', 4]]);
    allocateOrder(inventory, 'O1');
    inventory.lots.hold('MILK', 'M1', 'lab test');
    expect(reallocate(inventory, 'O1').status).toBe('allocated');
    expect(reserved(inventory, 'O1')).toEqual(['A-01-02-1 MILK M2 4']);
  });
});

describe('promising and the API', () => {
  it('leaves expired lots out of what can be promised', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'MILK', 6, { lot: 'M1', expiry: '2026-01-15' });
    put(inventory, 'A-01-02-1', 'MILK', 6, { lot: 'M2', expiry: '2026-02-01' });
    expect(availableToPromise(inventory, 'MILK', { warehouse: 'W1', date: '2026-01-15' })).toEqual([{ sku: 'MILK', warehouse: 'W1', onHand: 12, reserved: 0, unavailable: 6, available: 6 }]);
    expect(availableToPromise(inventory, 'MILK', { warehouse: 'W1', date: '2026-01-14' })[0]?.available).toBe(12);
  });

  it('allocates and reallocates through commands', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 6);
    order(inventory, 'O1', [['BOLT', 6]], { priority: 4 });
    order(inventory, 'O2', [['BOLT', 6]], { priority: 2 });
    const all = execute(inventory, { type: 'allocate' });
    expect(all.ok).toBe(true);
    expect(statuses((all as { value: AllocationResult[] }).value)).toEqual(['O2 allocated', 'O1 backordered']);
    const again = execute(inventory, { type: 'reallocate', order: 'O2' });
    expect(again).toMatchObject({ ok: true, value: { order: 'O2', status: 'allocated' } });
    expect(execute(inventory, { type: 'allocate', orders: ['O1'] })).toMatchObject({ ok: true, value: [{ order: 'O1', status: 'backordered' }] });
  });
});
