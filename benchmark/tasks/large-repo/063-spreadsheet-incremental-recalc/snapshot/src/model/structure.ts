import { MAX_ROWS } from '../address/a1.js';
import type { RangeRef } from '../address/range.js';
import { SheetError } from '../errors.js';
import { shiftRows } from '../formula/rewrite.js';
import type { Workbook } from './workbook.js';

function check(row: number, count: number): void {
  if (!Number.isInteger(row) || row < 1 || row > MAX_ROWS) {
    throw new SheetError('invalid_operation', `row ${row} is out of range`);
  }
  if (!Number.isInteger(count) || count < 1) {
    throw new SheetError('invalid_operation', 'the number of rows must be a whole number of at least 1');
  }
}

/** A named range as a formula would see it, moved the same way formulas are. */
function moveRange(range: RangeRef, sheet: string, at: number, count: number): RangeRef | null {
  const moved = shiftRows({ type: 'range', ref: { ...range, sheet } }, sheet, sheet, at, count);
  return moved.type === 'range' ? { ...moved.ref, sheet: null } : null;
}

function rebuild(workbook: Workbook, sheetName: string, at: number, count: number): void {
  const sheet = workbook.sheet(sheetName);
  const entries = sheet.entries();
  sheet.clear();
  for (const { row, col, cell } of entries) {
    if (row < at) {
      sheet.set(row, col, cell);
    } else if (count > 0 || row >= at - count) {
      sheet.set(row + count, col, cell);
    }
  }
  workbook.rewriteFormulas((formula, ownSheet) => shiftRows(formula, ownSheet, sheetName, at, count));
  workbook.names.remap(sheetName, (range) => moveRange(range, sheetName, at, count));
  workbook.history.clear();
  workbook.recalculate();
}

/**
 * Inserts `count` empty rows before row `row` (1-based) of a sheet. Cells below move down, and every formula
 * and named range that points at them follows.
 */
export function insertRows(workbook: Workbook, sheet: string, row: number, count = 1): void {
  check(row, count);
  const last = workbook.sheet(sheet).usedRange()?.end.row ?? -1;
  if (last + count >= MAX_ROWS) {
    throw new SheetError('invalid_operation', `inserting ${count} rows would push cells off the sheet`);
  }
  rebuild(workbook, sheet, row - 1, count);
}

/** Deletes rows `row` to `row + count - 1` (1-based). References to deleted cells become `#REF!`. */
export function deleteRows(workbook: Workbook, sheet: string, row: number, count = 1): void {
  check(row, count);
  rebuild(workbook, sheet, row - 1, -count);
}
