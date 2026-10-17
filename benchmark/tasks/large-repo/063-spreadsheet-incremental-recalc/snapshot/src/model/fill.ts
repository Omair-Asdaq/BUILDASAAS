import { formatAddress, quoteSheet } from '../address/a1.js';
import { printFormula } from '../formula/printer.js';
import { offsetFormula } from '../formula/rewrite.js';
import type { Input } from './input.js';
import type { Workbook } from './workbook.js';

/** Copies the first row of a range into every row below it, moving formulas as a paste would. One edit. */
export function fillDown(workbook: Workbook, address: string): void {
  const { sheet, range } = workbook.locateRange(address);
  const entries: [string, Input][] = [];
  for (let col = range.start.col; col <= range.end.col; col += 1) {
    const source = workbook.cellAt({ sheet, row: range.start.row, col });
    for (let row = range.start.row + 1; row <= range.end.row; row += 1) {
      const target = `${quoteSheet(sheet)}!${formatAddress(row, col)}`;
      if (source?.formula) {
        entries.push([target, `=${printFormula(offsetFormula(source.formula, row - range.start.row, 0))}`]);
      } else {
        entries.push([target, source?.input ?? null]);
      }
    }
  }
  workbook.setCells(entries);
}

/** Fills a one-column range with `start`, `start + step`, ... One edit. */
export function fillSeries(workbook: Workbook, address: string, start: number, step = 1): void {
  const { sheet, range } = workbook.locateRange(address);
  const entries: [string, Input][] = [];
  for (let row = range.start.row; row <= range.end.row; row += 1) {
    entries.push([`${quoteSheet(sheet)}!${formatAddress(row, range.start.col)}`, start + step * (row - range.start.row)]);
  }
  workbook.setCells(entries);
}
