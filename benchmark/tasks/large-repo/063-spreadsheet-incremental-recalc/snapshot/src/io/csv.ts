import { formatAddress, quoteSheet } from '../address/a1.js';
import { SheetError } from '../errors.js';
import type { Input } from '../model/input.js';
import type { Workbook } from '../model/workbook.js';
import { displayValue } from '../values.js';

/** Parses CSV (RFC 4180: fields in double quotes may hold the delimiter, newlines and `""`). */
export function parseCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let index = 0;
  const source = text.replace(/\r\n?/g, '\n');
  while (index < source.length) {
    const char = source[index] as string;
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        quoted = false;
      } else {
        field += char;
      }
      index += 1;
      continue;
    }
    if (char === '"' && field === '') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
    index += 1;
  }
  if (quoted) {
    throw new SheetError('invalid_csv', 'a quoted field is not closed');
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function quote(field: string, delimiter: string): string {
  return /["\n\r]/.test(field) || field.includes(delimiter) ? `"${field.replace(/"/g, '""')}"` : field;
}

export function formatCsv(rows: readonly (readonly string[])[], delimiter = ','): string {
  return rows.map((row) => row.map((field) => quote(field, delimiter)).join(delimiter)).join('\n');
}

/**
 * Writes CSV into a sheet with its first field at `at`: each field is typed into its cell as an input
 * (numbers become numbers, `=` starts a formula), as one edit. Empty fields clear their cells.
 */
export function importCsv(workbook: Workbook, text: string, at = 'A1', delimiter = ','): number {
  const start = workbook.locate(at);
  const entries: [string, Input][] = [];
  parseCsv(text, delimiter).forEach((row, rowIndex) => {
    row.forEach((field, colIndex) => {
      entries.push([`${quoteSheet(start.sheet)}!${formatAddress(start.row + rowIndex, start.col + colIndex)}`, field === '' ? null : field]);
    });
  });
  workbook.setCells(entries);
  return entries.length;
}

/** A sheet's values (not its formulas), from A1 to the last used cell, as CSV. */
export function exportCsv(workbook: Workbook, sheet: string, delimiter = ','): string {
  const range = workbook.sheet(sheet).usedRange();
  if (range === null) {
    return '';
  }
  const rows: string[][] = [];
  for (let row = 0; row <= range.end.row; row += 1) {
    const fields: string[] = [];
    for (let col = 0; col <= range.end.col; col += 1) {
      fields.push(displayValue(workbook.cellAt({ sheet, row, col })?.value ?? null));
    }
    rows.push(fields);
  }
  return formatCsv(rows, delimiter);
}
