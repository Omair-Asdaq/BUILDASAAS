// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import {
  FixedClock,
  Workbook,
  copy,
  deleteRows,
  errorValue,
  fromDocument,
  importCsv,
  insertRows,
  paste,
  toDocument,
} from '../snapshot/src/index.js';

const CYCLE = errorValue('#CYCLE!');

function book(cells: Record<string, string | number | null>, sheets?: string[]): Workbook {
  const workbook = new Workbook(sheets === undefined ? {} : { sheets });
  workbook.setCells(cells);
  return workbook;
}

function listen(workbook: Workbook) {
  const events: { cells: readonly { address: string; before: unknown; after: unknown }[] }[] = [];
  workbook.on('change', (event) => events.push(event));
  return events;
}

const evaluated = (workbook: Workbook) => workbook.lastRecalc.evaluated;

describe('the dependency graph', () => {
  it("lists a cell's direct precedents and dependents in workbook order", () => {
    const workbook = book({ A1: 1, A2: 2, B1: '=SUM(A1:A3)', B2: '=B1*A1', C1: '=Other!A1+A1' }, ['Sheet1', 'Other']);
    expect(workbook.precedents('B1')).toEqual(['Sheet1!A1', 'Sheet1!A2', 'Sheet1!A3']);
    expect(workbook.precedents('B2')).toEqual(['Sheet1!A1', 'Sheet1!B1']);
    expect(workbook.precedents('C1')).toEqual(['Sheet1!A1', 'Other!A1']);
    expect(workbook.precedents('A1')).toEqual([]);
    expect(workbook.dependents('A1')).toEqual(['Sheet1!B1', 'Sheet1!C1', 'Sheet1!B2']);
    expect(workbook.dependents('A3')).toEqual(['Sheet1!B1']);
    expect(workbook.dependents('Other!A1')).toEqual(['Sheet1!C1']);
  });

  it('follows formulas as they change and go', () => {
    const workbook = book({ A1: 1, A2: 2, B1: '=A1', B2: '=A1+A1' });
    workbook.setCell('B2', '=A2');
    expect(workbook.precedents('B2')).toEqual(['Sheet1!A2']);
    expect(workbook.dependents('A1')).toEqual(['Sheet1!B1']);
    workbook.setCell('B1', 7);
    expect(workbook.dependents('A1')).toEqual([]);
    expect(workbook.precedents('B1')).toEqual([]);
  });
});

describe('incremental recalculation', () => {
  it('evaluates only the formulas a change reaches, each after its precedents', () => {
    const workbook = book({ A1: 1, B1: '=A1+1', C1: '=B1+1', D1: 5, E1: '=D1*2', F1: '=SUM(A1:A2)' });
    workbook.setCell('A1', 2);
    expect(evaluated(workbook)).toEqual(['Sheet1!B1', 'Sheet1!C1', 'Sheet1!F1']);
    expect([workbook.getValue('C1'), workbook.getValue('F1'), workbook.getValue('E1')]).toEqual([4, 2, 10]);
    workbook.setCell('A2', 10);
    expect(evaluated(workbook)).toEqual(['Sheet1!F1']);
    workbook.setCell('B1', '=A1*10');
    expect(evaluated(workbook)).toEqual(['Sheet1!B1', 'Sheet1!C1']);
    expect(workbook.getValue('C1')).toBe(21);
    workbook.setCell('D2', 'nothing reads me');
    expect(evaluated(workbook)).toEqual([]);
  });

  it('takes the first ready cell in workbook order, across sheets', () => {
    const workbook = book(
      { 'Sheet2!A1': '=Sheet1!A1*2', 'Sheet1!B1': '=Sheet2!A1+1', 'Sheet1!A2': '=Sheet1!A1+1', 'Sheet1!C5': '=B1+A2', 'Sheet1!A1': 1 },
      ['Sheet1', 'Sheet2'],
    );
    workbook.setCell('A1', 3);
    expect(evaluated(workbook)).toEqual(['Sheet1!A2', 'Sheet2!A1', 'Sheet1!B1', 'Sheet1!C5']);
    expect(workbook.getValue('C5')).toBe(11);
  });

  it('always evaluates volatile cells and what reads them', () => {
    const clock = new FixedClock(new Date(Date.UTC(2024, 0, 1)));
    const workbook = new Workbook({ clock });
    workbook.setCells({ A1: '=NOW()', B1: '=A1+1', C1: 5, D1: '=C1*2', E1: 'x', F1: '=E1' });
    clock.advanceDays(1);
    workbook.setCell('C1', 6);
    expect(evaluated(workbook)).toEqual(['Sheet1!A1', 'Sheet1!B1', 'Sheet1!D1']);
    expect(workbook.getValue('A1')).toBe(45293);
  });

  it('gives cycle cells #CYCLE! without evaluating them, and evaluates what reads them', () => {
    const workbook = book({ A1: '=B1+C1', B1: '=A1', C1: 1, D1: '=A1*2', E1: '=IFERROR(B1, "loop")' });
    workbook.setCell('C1', 2);
    expect(evaluated(workbook)).toEqual(['Sheet1!D1', 'Sheet1!E1']);
    expect(workbook.lastRecalc.cycles).toEqual(['Sheet1!A1', 'Sheet1!B1']);
    expect([workbook.getValue('A1'), workbook.getValue('B1'), workbook.getValue('D1'), workbook.getValue('E1')]).toEqual([CYCLE, CYCLE, CYCLE, 'loop']);
    workbook.setCell('B1', 5);
    expect(evaluated(workbook)).toEqual(['Sheet1!A1', 'Sheet1!D1', 'Sheet1!E1']);
    expect(workbook.lastRecalc.cycles).toEqual([]);
    expect([workbook.getValue('A1'), workbook.getValue('D1'), workbook.getValue('E1')]).toEqual([7, 14, 5]);
    workbook.setCell('F1', '=F1+1');
    expect(workbook.lastRecalc.cycles).toEqual(['Sheet1!F1']);
    expect(evaluated(workbook)).toEqual([]);
  });

  it('recalculates a chain of ten thousand formulas without overflowing the stack', () => {
    const cells: Record<string, string | number> = { A1: 1 };
    for (let row = 2; row <= 10_001; row += 1) {
      cells[`A${row}`] = `=A${row - 1}+1`;
    }
    const workbook = book(cells);
    expect(workbook.getValue('A10001')).toBe(10_001);
    workbook.setCell('A1', 2);
    expect(workbook.getValue('A10001')).toBe(10_002);
    expect(evaluated(workbook)).toHaveLength(10_000);
    expect(evaluated(workbook)[0]).toBe('Sheet1!A2');
    expect(evaluated(workbook).at(-1)).toBe('Sheet1!A10001');
    workbook.recalculate();
    expect(evaluated(workbook)).toHaveLength(10_000);
    expect(workbook.getValue('A10001')).toBe(10_002);
  });
});

describe('batches and change events', () => {
  it('recalculates a batch once, when it returns', () => {
    const workbook = book({ A1: 1, A2: 2, B1: '=A1+A2', C1: '=B1*2' });
    const events = listen(workbook);
    workbook.batch(() => {
      workbook.setCell('A1', 3);
      workbook.setCell('A2', 4);
      expect(workbook.getValue('B1')).toBe(3);
      workbook.batch(() => workbook.setCell('A1', 5));
      expect(events).toHaveLength(0);
    });
    expect(events).toHaveLength(1);
    expect(evaluated(workbook)).toEqual(['Sheet1!B1', 'Sheet1!C1']);
    expect(events[0]?.cells).toEqual([
      { address: 'Sheet1!A1', before: 1, after: 5 },
      { address: 'Sheet1!A2', before: 2, after: 4 },
      { address: 'Sheet1!B1', before: 3, after: 9 },
      { address: 'Sheet1!C1', before: 6, after: 18 },
    ]);
  });

  it('lists edited cells first, then formulas in evaluation order, and only what changed', () => {
    const workbook = book(
      { 'Sheet2!A1': '=Sheet1!A1*2', 'Sheet1!B1': '=Sheet2!A1+1', 'Sheet1!A2': '=Sheet1!A1+1', 'Sheet1!C5': '=B1+A2', 'Sheet1!A1': 1, 'Sheet1!D1': '=A1>0', 'Sheet1!Z9': 0 },
      ['Sheet1', 'Sheet2'],
    );
    const events = listen(workbook);
    workbook.setCells([
      ['Z9', 1],
      ['A1', 2],
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]?.cells.map((change) => change.address)).toEqual(['Sheet1!Z9', 'Sheet1!A1', 'Sheet1!A2', 'Sheet2!A1', 'Sheet1!B1', 'Sheet1!C5']);
    workbook.setCell('A1', 2);
    expect(events).toHaveLength(1);
  });
});

describe('undo of a batch', () => {
  it('reverts every edit of a batch in one undo step', () => {
    const workbook = book({ A1: 1, A2: 2, B1: '=A1+A2' });
    workbook.batch(() => {
      workbook.setCell('A1', 10);
      workbook.setCells({ A2: 20, A3: 30 });
      workbook.setCell('A1', 11);
    });
    expect(workbook.getValue('B1')).toBe(31);
    const events = listen(workbook);
    workbook.undo();
    expect([workbook.getValue('A1'), workbook.getValue('A2'), workbook.getValue('A3'), workbook.getValue('B1')]).toEqual([1, 2, null, 3]);
    expect(events).toHaveLength(1);
    expect(evaluated(workbook)).toEqual(['Sheet1!B1']);
    workbook.redo();
    expect([workbook.getValue('A1'), workbook.getValue('A3'), workbook.getValue('B1')]).toEqual([11, 30, 31]);
    workbook.undo();
    expect(() => workbook.undo()).not.toThrow();
    expect(workbook.getValue('A1')).toBeNull();
  });
});

describe('functions registered later', () => {
  it('recalculates the callers of a function when it is registered, and makes them volatile if it is', () => {
    const workbook = book({ A1: 4, B1: '=DOUBLE(A1)', C1: '=B1+1', D1: '=TICKS()', E1: '=D1*10', F1: 1, G1: '=F1' });
    expect(workbook.getValue('B1')).toEqual(errorValue('#NAME?'));
    workbook.functions.register({ name: 'DOUBLE', minArgs: 1, maxArgs: 1, call: ([x]) => (typeof x === 'number' ? x * 2 : errorValue('#VALUE!')) });
    expect(evaluated(workbook)).toEqual(['Sheet1!B1', 'Sheet1!C1']);
    expect(workbook.getValue('C1')).toBe(9);
    let ticks = 0;
    workbook.functions.register({ name: 'TICKS', minArgs: 0, maxArgs: 0, volatile: true, call: () => (ticks += 1) });
    expect(evaluated(workbook)).toEqual(['Sheet1!D1', 'Sheet1!E1']);
    workbook.setCell('F1', 2);
    expect(evaluated(workbook)).toEqual(['Sheet1!D1', 'Sheet1!E1', 'Sheet1!G1']);
    expect(workbook.getValue('E1')).toBe(20);
    workbook.functions.register({ name: 'UNUSED', minArgs: 0, maxArgs: 0, call: () => 0 });
    expect(evaluated(workbook)).toEqual(['Sheet1!D1', 'Sheet1!E1', 'Sheet1!G1']);
  });
});

describe('names', () => {
  it('recalculates the users of a name when it is defined or redefined, and follows its cells', () => {
    const workbook = book({ A1: 1, A2: 2, A3: 3, B1: '=SUM(Data)', B2: '=B1*2', C1: '=A1+1' });
    expect(workbook.getValue('B1')).toEqual(errorValue('#NAME?'));
    workbook.defineName('Data', 'A1:A2');
    expect(evaluated(workbook)).toEqual(['Sheet1!B1', 'Sheet1!B2']);
    expect(workbook.getValue('B2')).toBe(6);
    workbook.defineName('Data', 'A1:A3');
    expect(evaluated(workbook)).toEqual(['Sheet1!B1', 'Sheet1!B2']);
    expect(workbook.precedents('B1')).toEqual(['Sheet1!A1', 'Sheet1!A2', 'Sheet1!A3']);
    workbook.setCell('A3', 4);
    expect(evaluated(workbook)).toEqual(['Sheet1!B1', 'Sheet1!B2']);
    expect(workbook.getValue('B1')).toBe(7);
    workbook.removeName('Data');
    expect(evaluated(workbook)).toEqual(['Sheet1!B1', 'Sheet1!B2']);
    expect(workbook.getValue('B1')).toEqual(errorValue('#NAME?'));
  });

  it('finds a cycle through a name', () => {
    const workbook = book({ A1: '=SUM(Self)+1', B1: '=A1' });
    workbook.defineName('Self', 'A1');
    expect(workbook.lastRecalc.cycles).toEqual(['Sheet1!A1']);
    expect(evaluated(workbook)).toEqual(['Sheet1!B1']);
    expect(workbook.getValue('B1')).toEqual(CYCLE);
  });
});

describe('full recalculations', () => {
  it('rebuilds the graph after rows are inserted or deleted', () => {
    const workbook = book({ A1: 1, A2: 2, B5: '=A2*10', C5: '=SUM(A1:A2)', D5: 'x' });
    insertRows(workbook, 'Sheet1', 2, 1);
    expect(evaluated(workbook)).toEqual(['Sheet1!B6', 'Sheet1!C6']);
    expect(workbook.dependents('A3')).toEqual(['Sheet1!B6', 'Sheet1!C6']);
    expect(workbook.dependents('A2')).toEqual(['Sheet1!C6']);
    workbook.setCell('A3', 5);
    expect(evaluated(workbook)).toEqual(['Sheet1!B6', 'Sheet1!C6']);
    expect(workbook.getValue('B6')).toBe(50);
    workbook.setCell('A2', 7);
    expect(evaluated(workbook)).toEqual(['Sheet1!C6']);
    deleteRows(workbook, 'Sheet1', 1, 1);
    expect(evaluated(workbook)).toEqual(['Sheet1!B5', 'Sheet1!C5']);
    expect(workbook.dependents('A2')).toEqual(['Sheet1!B5', 'Sheet1!C5']);
    expect(workbook.getValue('C5')).toBe(12);
    workbook.setCell('A1', 100);
    expect(evaluated(workbook)).toEqual(['Sheet1!C5']);
    expect(workbook.getValue('C5')).toBe(105);
  });

  it('rebuilds the graph when sheets are added, renamed and deleted', () => {
    const workbook = book({ A1: '=Later!A1*2', B1: '=Data!A1+1', 'Data!A1': 1 }, ['Sheet1', 'Data']);
    workbook.addSheet('Later');
    expect(evaluated(workbook)).toEqual(['Sheet1!A1', 'Sheet1!B1']);
    workbook.setCell('Later!A1', 4);
    expect(evaluated(workbook)).toEqual(['Sheet1!A1']);
    expect(workbook.getValue('A1')).toBe(8);
    workbook.renameSheet('Data', 'Facts');
    expect(workbook.precedents('B1')).toEqual(['Facts!A1']);
    workbook.setCell('Facts!A1', 10);
    expect(evaluated(workbook)).toEqual(['Sheet1!B1']);
    expect(workbook.getValue('B1')).toBe(11);
    workbook.deleteSheet('Later');
    expect(evaluated(workbook)).toEqual(['Sheet1!A1', 'Sheet1!B1']);
    expect(workbook.precedents('A1')).toEqual([]);
  });

  it('evaluates everything once on load and on recalculate(), then edits incrementally', () => {
    const original = book({ A1: 1, B1: '=A1*2', C1: '=B1+1', D1: '=D1' });
    const loaded = fromDocument(toDocument(original));
    expect(evaluated(loaded)).toEqual(['Sheet1!B1', 'Sheet1!C1']);
    expect(loaded.lastRecalc.cycles).toEqual(['Sheet1!D1']);
    loaded.setCell('A1', 2);
    expect(evaluated(loaded)).toEqual(['Sheet1!B1', 'Sheet1!C1']);
    expect(loaded.getValue('C1')).toBe(5);
    loaded.recalculate();
    expect(evaluated(loaded)).toEqual(['Sheet1!B1', 'Sheet1!C1']);
    expect(loaded.lastRecalc.cycles).toEqual(['Sheet1!D1']);
  });
});

describe('every edit', () => {
  it('recalculates undo and redo incrementally, each as one batch', () => {
    const workbook = book({ A1: 1, B1: '=A1*2', C1: '=5' });
    workbook.setCells({ A1: 2, D1: '=A1+B1' });
    const events = listen(workbook);
    workbook.undo();
    expect(events).toHaveLength(1);
    expect(evaluated(workbook)).toEqual(['Sheet1!B1']);
    expect(workbook.getValue('B1')).toBe(2);
    workbook.redo();
    expect(events).toHaveLength(2);
    expect(evaluated(workbook)).toEqual(['Sheet1!B1', 'Sheet1!D1']);
    expect(workbook.getValue('D1')).toBe(6);
  });

  it('recalculates a paste and a CSV import incrementally, each as one batch', () => {
    const workbook = book({ A1: 1, A2: 2, B1: '=A1*2', C1: '=7', E5: '=SUM(D1:E2)' });
    const events = listen(workbook);
    paste(workbook, copy(workbook, 'B1'), 'B2');
    expect(evaluated(workbook)).toEqual(['Sheet1!B2']);
    expect(workbook.getValue('B2')).toBe(4);
    importCsv(workbook, '1,2\n3,4', 'D1');
    expect(evaluated(workbook)).toEqual(['Sheet1!E5']);
    expect(workbook.getValue('E5')).toBe(10);
    expect(events).toHaveLength(2);
  });
});
