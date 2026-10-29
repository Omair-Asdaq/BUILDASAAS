import { describe, expect, it } from 'vitest';
import { allocateOrder, cancelOrder, releaseOrder } from '../allocation/allocate.js';
import { importOrders, exportStock } from '../api/import.js';
import { createAsn } from '../inbound/asn.js';
import { confirmPick } from '../picking/confirm.js';
import { pickList } from '../picking/pick-list.js';
import { planWaves } from '../picking/waves.js';
import { shipOrder } from '../shipping/shipping.js';
import { order, put, reserved, world } from '../testing/fixtures.js';
import { backorders } from './backorders.js';

describe('orders', () => {
  it('allocates, picks and ships an order', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 20);
    order(inventory, 'O1', [['BOLT', 8]]);
    expect(allocateOrder(inventory, 'O1')).toMatchObject({ order: 'O1', status: 'allocated', lines: [{ line: 1, sku: 'BOLT', requested: 8, allocated: 8, backordered: 0 }] });
    expect(reserved(inventory, 'O1')).toEqual(['A-01-01-1 BOLT R000001 8']);
    const tasks = pickList(inventory);
    expect(tasks).toMatchObject([{ location: 'A-01-01-1', quantity: 8, cases: 0, eaches: 8, order: 'O1' }]);
    expect(confirmPick(inventory, tasks[0]?.reservation as number, 8, '2026-01-11')).toMatchObject({ short: 0, adjustment: null, movement: { to: 'STAGE-1', quantity: 8 } });
    expect(inventory.orders.get('O1').status).toBe('picked');
    const shipment = shipOrder(inventory, 'O1', '2026-01-11');
    expect(shipment.cartons).toEqual([{ number: 1, items: [{ sku: 'BOLT', quantity: 8 }], grams: 160 }]);
    expect(inventory.orders.get('O1').status).toBe('shipped');
    expect(inventory.onHand('A-01-01-1', 'BOLT', 'R000001')).toBe(12);
    expect(inventory.onHand('STAGE-1', 'BOLT', 'R000001')).toBe(0);
  });

  it('allocates what it can, backorders the rest, and promises it from inbound stock', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 5);
    order(inventory, 'O1', [['BOLT', 8]]);
    expect(allocateOrder(inventory, 'O1')).toMatchObject({ status: 'partially-allocated', lines: [{ requested: 8, allocated: 5, backordered: 3 }] });
    const asn = createAsn(inventory, { id: 'ASN1', warehouse: 'W1', supplier: 'Bolts Ltd', expectedOn: '2026-01-20', lines: [{ sku: 'BOLT', expected: 10 }] });
    expect(backorders(inventory, '2026-01-12', [asn])).toEqual([{ order: 'O1', line: 1, sku: 'BOLT', missing: 3, age: 2, promise: '2026-01-20' }]);
    expect(releaseOrder(inventory, 'O1')).toHaveLength(1);
    expect(inventory.orders.get('O1').status).toBe('open');
    cancelOrder(inventory, 'O1');
    expect(inventory.orders.get('O1').status).toBe('cancelled');
    expect(() => allocateOrder(inventory, 'O1')).toThrow(/cancelled/);
  });

  it('writes off what a picker could not find', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 5);
    order(inventory, 'O1', [['BOLT', 5]]);
    allocateOrder(inventory, 'O1');
    const [task] = pickList(inventory);
    const result = confirmPick(inventory, task?.reservation as number, 3, '2026-01-11');
    expect(result).toMatchObject({ short: 2, adjustment: { quantity: 2, reason: 'short pick' } });
    expect(inventory.onHand('A-01-01-1', 'BOLT', 'R000001')).toBe(0);
    expect(inventory.orders.get('O1').status).toBe('partially-allocated');
  });

  it('plans waves by ship date and priority', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 30);
    order(inventory, 'O1', [['BOLT', 5]], { shipDate: '2026-01-12' });
    order(inventory, 'O2', [['BOLT', 5]], { shipDate: '2026-01-12', priority: 1 });
    order(inventory, 'O3', [['BOLT', 5]], { shipDate: '2026-01-11' });
    for (const id of ['O1', 'O2', 'O3']) {
      allocateOrder(inventory, id);
    }
    expect(planWaves(inventory, { maxOrders: 2 })).toEqual([
      { number: 1, warehouse: 'W1', orders: ['O3', 'O2'], units: 10, tasks: 2 },
      { number: 2, warehouse: 'W1', orders: ['O1'], units: 5, tasks: 1 },
    ]);
  });

  it('imports orders from CSV and exports stock', () => {
    const inventory = world();
    const csv = [
      'order,customer,warehouse,line,sku,quantity,priority,ordered,ship,complete,split',
      'O7,ACME,W1,1,BOLT,4,2,2026-01-10,2026-01-12,yes,no',
      'O7,ACME,W1,2,WIDGET,12,2,2026-01-10,2026-01-12,yes,no',
      'O8,,W2,1,BOLT,1,,2026-01-11,,,',
    ].join('\n');
    const [o7, o8] = importOrders(inventory, csv);
    expect(o7).toMatchObject({ id: 'O7', customer: 'ACME', priority: 2, shipDate: '2026-01-12', shipComplete: true, allowSplit: false, lines: [{ line: 1, sku: 'BOLT', quantity: 4 }, { line: 2, sku: 'WIDGET', quantity: 12 }] });
    expect(o8).toMatchObject({ id: 'O8', customer: null, warehouse: 'W2', priority: 5, shipDate: '2026-01-11', shipComplete: false });
    put(inventory, 'A-01-01-1', 'MILK', 6, { lot: 'M1' });
    expect(exportStock(inventory)).toBe('location,sku,lot,expiry,quantity,reserved\nA-01-01-1,MILK,M1,2026-01-19,6,0\n');
    expect(() => importOrders(inventory, 'order,sku\nO9,BOLT\n')).toThrow(/lacks/);
  });
});
