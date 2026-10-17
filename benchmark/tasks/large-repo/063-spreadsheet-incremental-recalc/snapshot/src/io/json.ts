import { formatAddress, quoteSheet } from '../address/a1.js';
import { formatRangeRef, parseRangeRef } from '../address/range.js';
import { SheetError } from '../errors.js';
import { parseInput } from '../model/input.js';
import { Workbook } from '../model/workbook.js';
import type { WorkbookOptions } from '../model/workbook.js';

/** A workbook as JSON: its inputs and names. Values are not stored; loading recalculates them. */
export interface WorkbookDocument {
  readonly format: 'gridcalc';
  readonly version: 1;
  readonly sheets: readonly { readonly name: string; readonly cells: Readonly<Record<string, string>> }[];
  readonly names: readonly { readonly name: string; readonly sheet: string; readonly range: string }[];
}

export function toDocument(workbook: Workbook): WorkbookDocument {
  return {
    format: 'gridcalc',
    version: 1,
    sheets: workbook.sheetNames().map((name) => ({
      name,
      cells: Object.fromEntries(workbook.sheet(name).entries().map(({ row, col, cell }) => [formatAddress(row, col), cell.input])),
    })),
    names: workbook.names.list().map((named) => ({ name: named.name, sheet: named.sheet, range: formatRangeRef(named.range) })),
  };
}

/** A workbook from its document: every input written, every name defined, then one recalculation. */
export function fromDocument(document: WorkbookDocument, options: Omit<WorkbookOptions, 'sheets'> = {}): Workbook {
  if (document.format !== 'gridcalc' || document.version !== 1 || !Array.isArray(document.sheets) || document.sheets.length === 0) {
    throw new SheetError('invalid_document', 'not a gridcalc document this version can read');
  }
  const workbook = new Workbook({ ...options, sheets: document.sheets.map((sheet) => sheet.name) });
  for (const sheet of document.sheets) {
    for (const [address, input] of Object.entries(sheet.cells) as [string, string][]) {
      workbook.write(workbook.locate(`${quoteSheet(sheet.name)}!${address}`), parseInput(input));
    }
  }
  for (const named of document.names ?? []) {
    workbook.names.define(named.name, named.sheet, parseRangeRef(named.range));
  }
  workbook.recalculate();
  return workbook;
}
