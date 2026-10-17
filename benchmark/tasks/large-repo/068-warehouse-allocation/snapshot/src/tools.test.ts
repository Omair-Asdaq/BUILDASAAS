import { describe, expect, it } from 'vitest';
import { terminal } from './api/terminal.js';
import { charges } from './billing/charges.js';
import { reorderAdvice } from './forecast/reorder.js';
import { holdExpired, holdReport, quarantineLot } from './inventory/holds.js';
import { checkDigit, isValidGs1, labelLines, sscc } from './labels/gs1.js';
import { escalations } from './orders/priority.js';
import { clusterRounds, roundStops } from './picking/cluster.js';
import type { PickTask } from './picking/pick-list.js';
import { routeLength } from './picking/routing.js';
import { agingReport } from './reports/aging.js';
import { dashboard } from './reports/dashboard.js';
import { expiringStock } from './reports/expiry.js';
import { kpis } from './reports/kpis.js';
import { valuation } from './reports/valuation.js';
import { DockSchedule } from './scheduling/dock.js';
import { abcClasses } from './slotting/slotting.js';
import { order, put, world } from './testing/fixtures.js';
import { addDays } from './util/dates.js';

function task(order: string, location: string, sequence: number): PickTask {
  return { reservation: 0, order, line: 1, warehouse: 'W1', location, zone: 'A', sequence, sku: 'BOLT', lot: 'R000001', quantity: 1, cases: 0, eaches: 1 };
}

describe('reports', () => {
  it('reports expiry, ageing, value and charges', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'MILK', 6, { lot: 'M1', date: '2026-01-01' });
    put(inventory, 'A-01-02-1', 'MILK', 6, { lot: 'M2', expiry: '2026-03-01', date: '2025-10-01' });
    put(inventory, 'R-02-01-1', 'BOLT', 10, { date: '2025-12-01' });
    expect(expiringStock(inventory, '2026-01-10', 7)).toEqual([{ sku: 'MILK', lot: 'M1', expiry: '2026-01-15', daysLeft: 5, onHand: 6 }]);
    expect(agingReport(inventory, '2026-01-10')).toEqual([
      { sku: 'BOLT', buckets: { '0-30': 0, '31-60': 10, '61-90': 0, '90+': 0 } },
      { sku: 'MILK', buckets: { '0-30': 6, '31-60': 0, '61-90': 0, '90+': 6 } },
    ]);
    expect(valuation(inventory)).toEqual({
      rows: [
        { sku: 'BOLT', quantity: 10, value: 1 },
        { sku: 'MILK', quantity: 12, value: 10.8 },
      ],
      total: 11.8,
    });
    expect(charges(inventory, { receiving: 0.05, picking: 0.5, shipping: 0.02, storage: 0.001 }, '2026-01-01', '2026-01-02')).toEqual({ receiving: 0.3, picking: 0, shipping: 0, storage: 0.04, total: 0.34 });
    order(inventory, 'O1', [['BOLT', 4]]);
    expect(dashboard(inventory)).toMatchObject({ lines: 1, requested: 4, covered: 0, fillRate: 0, backorderedLines: 1, reservations: 0 });
    expect(kpis(inventory)).toEqual({ orderCycleDays: null, dockToStockDays: null, onTimePercent: null, shortPickPercent: null });
  });

  it('holds expired lots and quarantines them, and escalates old orders', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'MILK', 6, { lot: 'M1', date: '2026-01-01' });
    expect(holdExpired(inventory, '2026-01-16').map((lot) => lot.code)).toEqual(['M1']);
    expect(holdReport(inventory)).toEqual([{ sku: 'MILK', lot: 'M1', reason: 'expired 2026-01-15', onHand: 6 }]);
    expect(quarantineLot(inventory, 'MILK', 'M1', '2026-01-16')).toBe(6);
    expect(inventory.onHand('QA-1', 'MILK', 'M1')).toBe(6);
    order(inventory, 'O1', [['BOLT', 1]], { orderedAt: '2026-01-01' });
    expect(escalations(inventory, '2026-01-10')).toEqual([{ order: 'O1', from: 5, to: 2 }]);
  });

  it('advises reorders from shipped demand', () => {
    const inventory = world();
    put(inventory, 'A-01-01-1', 'BOLT', 8);
    for (let day = 0; day < 28; day += 1) {
      inventory.ledger.record({ kind: 'ship', sku: 'BOLT', lot: 'R000001', from: 'STAGE-1', to: null, quantity: 7, date: addDays('2026-01-01', day), reference: 'O9', reason: null });
    }
    expect(reorderAdvice(inventory, '2026-01-28')).toEqual([{ sku: 'BOLT', dailyDemand: 7, safetyStock: 0, reorderPoint: 49, onHand: 8, order: 139 }]);
  });
});

describe('tools', () => {
  it('ranks SKUs, routes pickers and fills totes', () => {
    expect(abcClasses(new Map([['BOLT', { picks: 8 }], ['WIDGET', { picks: 1 }], ['MILK', { picks: 1 }]]))).toEqual(
      new Map([
        ['BOLT', 'A'],
        ['MILK', 'B'],
        ['WIDGET', 'B'],
      ]),
    );
    expect(routeLength(['A-01-05-1', 'A-03-02-1'])).toBe(132);
    expect(routeLength(['A-01-05-1'])).toBe(15);
    const rounds = clusterRounds([task('O2', 'A-02-01-1', 2971), task('O1', 'A-01-01-1', 1011), task('O3', 'A-03-01-1', 3011), task('O1', 'A-03-02-1', 3021)], 2);
    expect(rounds.map((round) => round.map((route) => route.orders[0]))).toEqual([['O1', 'O2'], ['O3']]);
    expect(roundStops(rounds[0] ?? [])).toEqual(['A-01-01-1', 'A-02-01-1', 'A-03-02-1']);
  });

  it('books dock doors without overlaps', () => {
    const schedule = new DockSchedule({ W1: 2 });
    expect(schedule.book({ warehouse: 'W1', date: '2026-01-12', time: '08:00', minutes: 60, carrier: 'A', kind: 'inbound' }).door).toBe(1);
    expect(schedule.book({ warehouse: 'W1', date: '2026-01-12', time: '08:30', minutes: 60, carrier: 'B', kind: 'outbound' }).door).toBe(2);
    expect(() => schedule.book({ warehouse: 'W1', date: '2026-01-12', time: '08:45', minutes: 30, carrier: 'C', kind: 'inbound' })).toThrow(/no door free/);
    expect(schedule.freeSlots('W1', '2026-01-12', 60, '08:00', '10:00')).toEqual(['09:00']);
  });

  it('makes GS1 codes and labels', () => {
    expect(checkDigit('629104150021')).toBe(3);
    expect(isValidGs1('6291041500213')).toBe(true);
    expect(sscc(1, '0614141', 234567890)).toBe('106141412345678908');
    expect(labelLines({ sscc: '106141412345678908', count: 12, lot: 'M1', expiry: '2026-01-19' })).toEqual(['(00) 106141412345678908', '(37) 12', '(10) M1', '(17) 260119']);
  });

  it('runs terminal commands', () => {
    const inventory = world();
    expect(terminal(inventory, 'RCV A-01-01-1 BOLT 10', '2026-01-05')).toEqual({ ok: true, output: 'received 10 ea of BOLT lot R000001 at A-01-01-1' });
    expect(terminal(inventory, 'ADJ A-01-01-1 BOLT R000001 -2 broken box', '2026-01-05')).toEqual({ ok: true, output: 'adjusted BOLT at A-01-01-1 by -2' });
    expect(terminal(inventory, 'LOC A-01-01-1', '2026-01-05').output).toBe('A-01-01-1 (pick-face)\nBOLT R000001 8 ea');
    expect(terminal(inventory, 'ATP BOLT', '2026-01-05').output).toBe('W1: 8 available of 8\nW2: 0 available of 0');
    expect(terminal(inventory, 'FOO', '2026-01-05')).toEqual({ ok: false, output: "invalid_input: unknown command 'FOO'" });
  });
});
