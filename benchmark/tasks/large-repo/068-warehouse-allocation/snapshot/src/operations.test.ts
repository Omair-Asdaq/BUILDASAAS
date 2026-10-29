import { describe, expect, it } from 'vitest';
import { recordCount, startCount, countsDue } from './counts/cycle-count.js';
import { Inventory } from './inventory/inventory.js';
import { allocateOrder } from './allocation/allocate.js';
import { buildableKits, buildKits, defineKit } from './kitting/kits.js';
import { confirmPick } from './picking/confirm.js';
import { pickList } from './picking/pick-list.js';
import { putAway, suggestPutaway } from './putaway/putaway.js';
import { replenish, replenishmentTasks, setLevels } from './replenishment/replenish.js';
import { receiveReturn, returnable } from './returns/returns.js';
import { shipOrder } from './shipping/shipping.js';
import { order, put, world } from './testing/fixtures.js';

describe('warehouse operations', () => {
  it('replenishes pick faces from reserve, oldest lots first', () => {
    const inventory = world();
    setLevels(inventory, 'A-01-01-1', 'BOLT', 5, 20);
    put(inventory, 'A-01-01-1', 'BOLT', 3, { date: '2026-01-05' });
    put(inventory, 'R-02-02-1', 'BOLT', 10, { date: '2026-01-03' });
    put(inventory, 'R-02-01-1', 'BOLT', 10, { date: '2026-01-04' });
    expect(replenishmentTasks(inventory)).toEqual([
      { sku: 'BOLT', lot: 'R000002', from: 'R-02-02-1', to: 'A-01-01-1', quantity: 10 },
      { sku: 'BOLT', lot: 'R000003', from: 'R-02-01-1', to: 'A-01-01-1', quantity: 7 },
    ]);
    expect(replenish(inventory, '2026-01-06')).toHaveLength(2);
    expect(inventory.stock.list({ location: 'A-01-01-1' }).reduce((total, balance) => total + balance.quantity, 0)).toBe(20);
    expect(() => setLevels(inventory, 'R-02-01-1', 'BOLT', 1, 2)).toThrow(/not a pick face/);
  });

  it('counts a location and adjusts the differences', () => {
    const inventory = world();
    put(inventory, 'R-02-01-1', 'BOLT', 10);
    put(inventory, 'R-02-01-1', 'WIDGET', 5);
    const sheet = startCount(inventory, 'R-02-01-1', '2026-01-08');
    expect(sheet.lines).toEqual([
      { sku: 'BOLT', lot: 'R000001', expected: 10 },
      { sku: 'WIDGET', lot: 'R000002', expected: 5 },
    ]);
    const result = recordCount(inventory, sheet, [{ sku: 'BOLT', lot: 'R000001', quantity: 8 }, { sku: 'WIDGET', lot: 'R000002', quantity: 5 }], '2026-01-08');
    expect(result).toMatchObject({ variances: [{ sku: 'BOLT', lot: 'R000001', expected: 10, counted: 8, delta: -2 }], released: [] });
    expect(result.adjustments).toHaveLength(1);
    expect(countsDue(inventory, 'W1', '2026-01-10', 30)).not.toContain('R-02-01-1');
    expect(countsDue(inventory, 'W1', '2026-01-10', 30)).toContain('A-01-01-1');
    const stale = startCount(inventory, 'R-02-01-1', '2026-01-09');
    put(inventory, 'R-02-01-1', 'BOLT', 1, { lot: 'R000001' });
    expect(() => recordCount(inventory, stale, [], '2026-01-09')).toThrow(/count it again/);
  });

  it('suggests where to put stock away within capacity', () => {
    const inventory = new Inventory();
    inventory.addWarehouse({ code: 'W1' });
    inventory.addLocation({ code: 'R-01-01-1', warehouse: 'W1', kind: 'reserve', capacity: 10 });
    inventory.addLocation({ code: 'R-01-02-1', warehouse: 'W1', kind: 'reserve', capacity: 10 });
    inventory.addLocation({ code: 'DOCK', warehouse: 'W1', kind: 'dock' });
    inventory.addSku({ code: 'BOLT' });
    expect(suggestPutaway(inventory, 'W1', 'BOLT', 25)).toEqual({
      suggestions: [
        { location: 'R-01-01-1', quantity: 10 },
        { location: 'R-01-02-1', quantity: 10 },
      ],
      unplaced: 5,
    });
    put(inventory, 'DOCK', 'BOLT', 25);
    expect(() => putAway(inventory, 'DOCK', 'BOLT', 'R000001', 25, '2026-01-06')).toThrow(expect.objectContaining({ code: 'capacity_exceeded' }));
    expect(putAway(inventory, 'DOCK', 'BOLT', 'R000001', 15, '2026-01-06').map((movement) => [movement.to, movement.quantity])).toEqual([
      ['R-01-01-1', 10],
      ['R-01-02-1', 5],
    ]);
  });

  it('takes returns back, good stock to the dock and the rest to quarantine', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 20);
    order(inventory, 'O1', [['BOLT', 8]]);
    allocateOrder(inventory, 'O1');
    confirmPick(inventory, pickList(inventory)[0]?.reservation as number, 8, '2026-01-11');
    shipOrder(inventory, 'O1', '2026-01-11');
    expect(receiveReturn(inventory, { order: 'O1', sku: 'BOLT', lot: 'R000001', quantity: 3, condition: 'good', date: '2026-01-15' }).to).toBe('DOCK-1');
    expect(receiveReturn(inventory, { order: 'O1', sku: 'BOLT', lot: 'R000001', quantity: 2, condition: 'damaged', date: '2026-01-15' }).to).toBe('QA-1');
    expect(returnable(inventory, 'O1', 'BOLT')).toBe(3);
    expect(() => receiveReturn(inventory, { order: 'O1', sku: 'BOLT', lot: 'R000001', quantity: 4, condition: 'good', date: '2026-01-15' })).toThrow(expect.objectContaining({ code: 'invalid_quantity' }));
  });

  it('builds kits from free components', () => {
    const inventory = world();
    inventory.addSku({ code: 'KIT-A' });
    defineKit(inventory, { sku: 'KIT-A', components: [{ sku: 'BOLT', quantity: 4 }, { sku: 'WIDGET', quantity: 1 }] });
    put(inventory, 'A-01-01-1', 'BOLT', 10);
    put(inventory, 'R-02-01-1', 'WIDGET', 3);
    expect(buildableKits(inventory, 'KIT-A', 'W1')).toBe(2);
    buildKits(inventory, 'KIT-A', 2, 'A-01-02-1', '2026-01-06');
    expect(inventory.stock.total('BOLT')).toBe(2);
    expect(inventory.stock.total('WIDGET')).toBe(1);
    expect(inventory.stock.list({ location: 'A-01-02-1', sku: 'KIT-A' })).toMatchObject([{ quantity: 2 }]);
    expect(() => buildKits(inventory, 'KIT-A', 1, 'A-01-02-1', '2026-01-06')).toThrow(expect.objectContaining({ code: 'insufficient_stock' }));
  });
});
