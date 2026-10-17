import { formatAddress, quoteSheet } from '../address/a1.js';
import { SheetError } from '../errors.js';
import { compareValues } from '../values.js';
import type { CellValue } from '../values.js';
import type { Input } from './input.js';
import type { Workbook } from './workbook.js';

/**
 * Sorts the rows of a range by one of its columns (`by`, from 0), ascending unless told otherwise; ties keep
 * their order. A range holding formulas is refused: their references would not follow the rows. One edit.
 */
export function sortRange(workbook: Workbook, address: string, by = 0, descending = false): void {
  const { sheet, range } = workbook.locateRange(address);
  const width = range.end.col - range.start.col + 1;
  if (by < 0 || by >= width) {
    throw new SheetError('invalid_operation', `column ${by} is outside the range`);
  }
  const rows: (string | null)[][] = [];
  const keys: CellValue[] = [];
  for (let row = range.start.row; row <= range.end.row; row += 1) {
    const inputs: (string | null)[] = [];
    for (let col = range.start.col; col <= range.end.col; col += 1) {
      const cell = workbook.cellAt({ sheet, row, col });
      if (cell?.formula) {
        throw new SheetError('invalid_operation', `${formatAddress(row, col)} holds a formula; sort its values elsewhere`);
      }
      inputs.push(cell?.input ?? null);
    }
    keys.push(workbook.cellAt({ sheet, row, col: range.start.col + by })?.value ?? null);
    rows.push(inputs);
  }
  const order = rows.map((_, index) => index).sort((a, b) => {
    const result = compareValues(keys[a] ?? null, keys[b] ?? null);
    return (descending ? -result : result) || a - b;
  });
  const entries: [string, Input][] = [];
  order.forEach((from, offset) => {
    rows[from]?.forEach((input, col) => {
      entries.push([`${quoteSheet(sheet)}!${formatAddress(range.start.row + offset, range.start.col + col)}`, input]);
    });
  });
  workbook.setCells(entries);
}
