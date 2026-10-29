import { describe, expect, it } from 'vitest';
import { errorReport } from '../audit/errors.js';
import { formatValue } from '../format/number-format.js';
import { exportCsv, importCsv } from '../io/csv.js';
import { fromDocument, toDocument } from '../io/json.js';
import { errorValue } from '../values.js';
import type { ChangeEvent } from './workbook.js';
import { Workbook } from './workbook.js';
import { copy, paste } from './clipboard.js';
import { fillDown } from './fill.js';
import { replace } from './find.js';
import { sortRange } from './sort.js';
import { deleteRows, insertRows } from './structure.js';

describe('a workbook', () => {
  it('recalculates formulas when what they read changes', () => {
    const workbook = new Workbook();
    workbook.setCells({ A1: 1, B1: '=A1*2', C1: '=B1+A1' });
    workbook.setCell('A1', 5);
    expect([workbook.getValue('B1'), workbook.getValue('C1')]).toEqual([10, 15]);
    expect(workbook.getInput('B1')).toBe('=A1*2');
    workbook.setCell('B1', null);
    expect(workbook.getValue('C1')).toBe(5);
  });

  it('reads other sheets and named ranges', () => {
    const workbook = new Workbook({ sheets: ['Sheet1', 'Rates'] });
    workbook.setCells({ 'Rates!A1': 0.1, 'Rates!A2': 0.2, A1: '=SUM(Rates)', A2: '=Rates!A2*10', A3: '=Missing' });
    expect(workbook.getValue('A1')).toEqual(errorValue('#NAME?'));
    workbook.defineName('Rates', 'Rates!A1:A2');
    expect(workbook.getValue('A1')).toBeCloseTo(0.3);
    expect(workbook.getValue('A2')).toBe(2);
    expect(workbook.getValue('A3')).toEqual(errorValue('#NAME?'));
  });

  it('marks the cells of a cycle, and recovers when it is broken', () => {
    const workbook = new Workbook();
    workbook.setCells({ A1: '=B1+1', B1: '=A1+1', C1: '=A1', C2: '=IFERROR(A1, 0)', D1: '=D1' });
    expect([workbook.getValue('A1'), workbook.getValue('B1'), workbook.getValue('C1'), workbook.getValue('D1')]).toEqual(Array(4).fill(errorValue('#CYCLE!')));
    expect(workbook.getValue('C2')).toBe(0);
    workbook.setCell('A1', 1);
    expect([workbook.getValue('B1'), workbook.getValue('C1'), workbook.getValue('C2')]).toEqual([2, 1, 1]);
  });

  it('tells listeners which values changed, and says nothing when none did', () => {
    const workbook = new Workbook();
    workbook.setCells({ A1: 1, B1: '=A1*2', C1: 'unrelated' });
    const events: ChangeEvent[] = [];
    workbook.on('change', (event) => events.push(event));
    workbook.setCell('A1', 5);
    expect(events).toEqual([
      {
        cells: [
          { address: 'Sheet1!A1', before: 1, after: 5 },
          { address: 'Sheet1!B1', before: 2, after: 10 },
        ],
      },
    ]);
    workbook.setCell('A1', 5);
    expect(events).toHaveLength(1);
  });

  it('rewrites formulas when a sheet is renamed or deleted', () => {
    const workbook = new Workbook({ sheets: ['Sheet1', 'Data'] });
    workbook.setCells({ 'Data!A1': 7, A1: '=Data!A1*2' });
    workbook.renameSheet('Data', 'Q1 data');
    expect(workbook.getFormula('A1')).toBe("='Q1 data'!A1*2");
    expect(workbook.getValue('A1')).toBe(14);
    workbook.deleteSheet('Q1 data');
    expect(workbook.getFormula('A1')).toBe('=#REF!*2');
    expect(workbook.getValue('A1')).toEqual(errorValue('#REF!'));
  });

  it('moves cells and the references to them when rows are inserted and deleted', () => {
    const workbook = new Workbook();
    workbook.setCells({ A1: 1, A2: 2, A3: 3, B1: '=SUM(A1:A3)', B2: '=A3*10' });
    insertRows(workbook, 'Sheet1', 2, 2);
    expect(workbook.getValue('A5')).toBe(3);
    expect(workbook.getFormula('B1')).toBe('=SUM(A1:A5)');
    expect(workbook.getFormula('B4')).toBe('=A5*10');
    workbook.setCell('A2', 100);
    expect(workbook.getValue('B1')).toBe(106);
    deleteRows(workbook, 'Sheet1', 5, 1);
    expect(workbook.getFormula('B4')).toBe('=#REF!*10');
    expect(workbook.getValue('B1')).toBe(103);
  });

  it('undoes and redoes edits, a setCells call being one step', () => {
    const workbook = new Workbook();
    workbook.setCell('A1', 1);
    workbook.setCells({ A1: 2, A2: '=A1+1' });
    workbook.undo();
    expect([workbook.getValue('A1'), workbook.getValue('A2')]).toEqual([1, null]);
    workbook.redo();
    expect(workbook.getValue('A2')).toBe(3);
    workbook.undo();
    workbook.undo();
    expect(workbook.getValue('A1')).toBeNull();
    expect(() => workbook.undo()).toThrow(expect.objectContaining({ code: 'nothing_to_undo' }));
  });

  it('pastes formulas with their relative references moved', () => {
    const workbook = new Workbook();
    workbook.setCells({ A1: 1, A2: 2, B1: '=A1*$A$1' });
    paste(workbook, copy(workbook, 'B1'), 'B2');
    expect(workbook.getFormula('B2')).toBe('=A2*$A$1');
    expect(workbook.getValue('B2')).toBe(2);
    fillDown(workbook, 'B1:B3');
    expect(workbook.getFormula('B3')).toBe('=A3*$A$1');
  });

  it('imports and exports CSV', () => {
    const workbook = new Workbook();
    expect(importCsv(workbook, 'name,qty\n"Smith, J",3\nLee,=B2*2')).toBe(6);
    expect(workbook.getValue('B3')).toBe(6);
    expect(exportCsv(workbook, 'Sheet1')).toBe('name,qty\n"Smith, J",3\nLee,6');
  });

  it('saves and loads a workbook as a document', () => {
    const workbook = new Workbook({ sheets: ['Sheet1', 'Two words'] });
    workbook.setCells({ A1: 2, "'Two words'!B2": '=Sheet1!A1*3' });
    workbook.defineName('Base', 'A1');
    workbook.setCell('A2', '=Base+1');
    const loaded = fromDocument(JSON.parse(JSON.stringify(toDocument(workbook))));
    expect(loaded.getValue("'Two words'!B2")).toBe(6);
    expect(loaded.getValue('A2')).toBe(3);
    loaded.setCell('A1', 10);
    expect(loaded.getValue('A2')).toBe(11);
  });

  it('sorts, replaces and reports', () => {
    const workbook = new Workbook();
    workbook.setCells({ A1: 'pear', B1: 2, A2: 'apple', B2: 1, A3: 'fig', B3: 3, C1: '=1/0' });
    sortRange(workbook, 'A1:B3', 1);
    expect([workbook.getValue('A1'), workbook.getValue('A3')]).toEqual(['apple', 'fig']);
    expect(replace(workbook, 'fig', 'date')).toBe(1);
    expect(workbook.getValue('A3')).toBe('date');
    expect(errorReport(workbook)).toMatchObject({ total: 1, cells: ['Sheet1!C1'] });
    expect(formatValue(1234.5, '#,##0.00')).toBe('1,234.50');
    expect(formatValue(0.125, '0.0%')).toBe('12.5%');
  });
});
