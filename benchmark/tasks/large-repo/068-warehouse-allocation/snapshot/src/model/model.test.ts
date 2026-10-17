import { describe, expect, it } from 'vitest';
import { StockError } from '../errors.js';
import { parseCsv, formatCsv } from '../util/csv.js';
import { addDays, dayNumber, daysBetween, weekStart } from '../util/dates.js';
import { table } from '../util/table.js';
import { checkLocation, compareWalk, parseLocationCode, walkSequence } from './location.js';
import { breakdown, checkSku, formatQuantity, toEaches } from './sku.js';

describe('master data', () => {
  it('counts SKUs in eaches, packs and cases', () => {
    const widget = checkSku({ code: 'WIDGET', packs: { inner: 6, case: 12 } });
    expect(toEaches(widget, 2, 'case')).toBe(24);
    expect(breakdown(widget, 31)).toEqual({ cases: 2, inners: 1, eaches: 1 });
    expect(formatQuantity(widget, 31)).toBe('2 cs + 1 in + 1 ea');
    expect(formatQuantity(widget, 0)).toBe('0 ea');
    expect(() => checkSku({ code: 'BAD', packs: { inner: 5, case: 12 } })).toThrow(/whole inner packs/);
    expect(() => checkSku({ code: 'x' })).toThrow(StockError);
    expect(() => toEaches(checkSku({ code: 'BOLT' }), 1, 'case')).toThrow(/does not come in cases/);
  });

  it('reads location codes and walks them in a serpentine', () => {
    expect(parseLocationCode('A-01-03-2')).toEqual({ zone: 'A', aisle: 1, bay: 3, level: 2 });
    expect(walkSequence({ zone: 'A', aisle: 1, bay: 3, level: 2 })).toBe(1032);
    expect(walkSequence({ zone: 'A', aisle: 2, bay: 3, level: 1 })).toBe(2971);
    const staging = checkLocation({ code: 'STAGE-1', warehouse: 'W1', kind: 'staging' });
    expect(staging).toMatchObject({ zone: 'STAGE-1', sequence: 0, pickUnit: 'each', capacity: 0, blocked: false });
    expect(() => checkLocation({ code: 'X1', warehouse: 'W1', kind: 'pick-face' })).toThrow(/zone-aisle-bay-level/);
    const codes = ['A-02-05-1', 'A-01-07-1', 'A-02-01-1', 'A-01-02-1'].map((code) => checkLocation({ code, warehouse: 'W1', kind: 'reserve' }));
    expect(codes.sort(compareWalk).map((location) => location.code)).toEqual(['A-01-02-1', 'A-01-07-1', 'A-02-05-1', 'A-02-01-1']);
  });

  it('handles dates, CSV and tables', () => {
    expect(addDays('2026-02-27', 3)).toBe('2026-03-02');
    expect(daysBetween('2026-01-01', '2026-03-01')).toBe(59);
    expect(weekStart('2026-10-18')).toBe('2026-10-12');
    expect(() => dayNumber('2026-02-30')).toThrow(/does not exist/);
    expect(parseCsv('a,b\n1,"x, ""y"""\r\n2,z\n')).toEqual([
      { a: '1', b: 'x, "y"' },
      { a: '2', b: 'z' },
    ]);
    expect(formatCsv(['a', 'b'], [['1', 'x, "y"']])).toBe('a,b\n1,"x, ""y"""\n');
    expect(table(['sku', 'qty'], [['A', 5], ['BB', 10]])).toBe('sku  qty\n---  ---\nA      5\nBB    10');
  });
});
