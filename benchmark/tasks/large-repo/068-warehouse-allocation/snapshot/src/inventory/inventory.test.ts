import { describe, expect, it } from 'vitest';
import { allocateOrder } from '../allocation/allocate.js';
import { availableToPromise } from '../reports/atp.js';
import { order, put, reserved, world } from '../testing/fixtures.js';
import { auditInventory } from './audit.js';
import { exportState, importState } from './state.js';
import { createTransfer, inTransit, receiveTransfer, shipTransfer } from './transfers.js';

describe('inventory', () => {
  it('receives stock into lots, within capacity, never into blocked locations', () => {
    const inventory = world();
    expect(put(inventory, 'A-01-01-1', 'BOLT', 10)).toMatchObject({ kind: 'receipt', lot: 'R000001', to: 'A-01-01-1', quantity: 10 });
    expect(() => put(inventory, 'A-01-01-1', 'MILK', 6)).toThrow(/needs its lot/);
    expect(put(inventory, 'R-02-01-1', 'MILK', 2, { unit: 'case', lot: 'M1' }).quantity).toBe(12);
    expect(inventory.lots.get('MILK', 'M1').expiry).toBe('2026-01-19');
    inventory.addLocation({ code: 'A-01-03-1', warehouse: 'W1', kind: 'pick-face', capacity: 10 });
    put(inventory, 'A-01-03-1', 'BOLT', 8);
    expect(() => put(inventory, 'A-01-03-1', 'BOLT', 3)).toThrow(expect.objectContaining({ code: 'capacity_exceeded' }));
    inventory.location('A-01-02-1').blocked = true;
    expect(() => put(inventory, 'A-01-02-1', 'BOLT', 1)).toThrow(expect.objectContaining({ code: 'location_blocked' }));
  });

  it('moves only free stock, adjusts, and keeps the books consistent', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 10);
    order(inventory, 'O1', [['BOLT', 4]]);
    allocateOrder(inventory, 'O1');
    expect(reserved(inventory, 'O1')).toEqual(['A-01-01-1 BOLT R000001 4']);
    expect(() => inventory.move({ sku: 'BOLT', lot: 'R000001', from: 'A-01-01-1', to: 'A-01-02-1', quantity: 7, date: '2026-01-06' })).toThrow(/6 of BOLT/);
    inventory.move({ sku: 'BOLT', lot: 'R000001', from: 'A-01-01-1', to: 'A-01-02-1', quantity: 6, date: '2026-01-06' });
    expect(inventory.onHand('A-01-02-1', 'BOLT', 'R000001')).toBe(6);
    expect(inventory.adjust({ sku: 'BOLT', lot: 'R000001', location: 'A-01-02-1', delta: -2, date: '2026-01-06', reason: 'damaged' }).released).toEqual([]);
    inventory.adjust({ sku: 'BOLT', lot: 'R000001', location: 'A-01-02-1', delta: 1, date: '2026-01-06', reason: 'found' });
    expect(inventory.onHand('A-01-02-1', 'BOLT', 'R000001')).toBe(5);
    expect(() => inventory.adjust({ sku: 'BOLT', lot: 'R000001', location: 'A-01-02-1', delta: -10, date: '2026-01-06', reason: 'x' })).toThrow(expect.objectContaining({ code: 'insufficient_stock' }));
    expect(auditInventory(inventory)).toEqual([]);
  });

  it('promises only stock that is free to pick', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'MILK', 12, { lot: 'M1' });
    put(inventory, 'QA-1', 'MILK', 6, { lot: 'M2' });
    put(inventory, 'A-01-02-1', 'MILK', 6, { lot: 'M3' });
    inventory.lots.hold('MILK', 'M3', 'recall');
    expect(availableToPromise(inventory, 'MILK', { warehouse: 'W1' })).toEqual([{ sku: 'MILK', warehouse: 'W1', onHand: 24, reserved: 0, unavailable: 12, available: 12 }]);
    order(inventory, 'O1', [['MILK', 5]]);
    allocateOrder(inventory, 'O1');
    expect(reserved(inventory, 'O1')).toEqual(['A-01-01-1 MILK M1 5']);
    expect(availableToPromise(inventory, 'MILK')).toEqual([
      { sku: 'MILK', warehouse: 'W1', onHand: 24, reserved: 5, unavailable: 12, available: 7 },
      { sku: 'MILK', warehouse: 'W2', onHand: 0, reserved: 0, unavailable: 0, available: 0 },
    ]);
  });

  it('exports its state and rebuilds from it', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 10);
    put(inventory, 'A-01-02-1', 'MILK', 6, { lot: 'M1' });
    order(inventory, 'O1', [['BOLT', 3]]);
    allocateOrder(inventory, 'O1');
    inventory.lots.hold('MILK', 'M1', 'check');
    inventory.location('B-03-01-1').blocked = true;
    const state = exportState(inventory);
    const copy = importState(JSON.parse(JSON.stringify(state)));
    expect(exportState(copy)).toEqual(state);
    expect(put(copy, 'A-01-01-1', 'BOLT', 1).lot).toBe('R000002');
  });

  it('transfers stock between warehouses', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 10);
    createTransfer(inventory, { id: 'T1', from: 'W1', to: 'W2', lines: [{ sku: 'BOLT', quantity: 6 }] });
    expect(shipTransfer(inventory, 'T1', '2026-01-06')).toHaveLength(1);
    expect(inTransit(inventory).get('BOLT')).toBe(6);
    receiveTransfer(inventory, 'T1', 'DOCK-2', '2026-01-07');
    expect(inventory.onHand('DOCK-2', 'BOLT', 'R000001')).toBe(6);
    expect(inventory.onHand('A-01-01-1', 'BOLT', 'R000001')).toBe(4);
    expect(inTransit(inventory).size).toBe(0);
  });
});
