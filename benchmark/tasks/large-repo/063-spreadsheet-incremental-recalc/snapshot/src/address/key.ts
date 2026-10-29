import { SheetError } from '../errors.js';
import { formatAddress, parseCellRef } from './a1.js';

/** A cell's identity across the workbook: `Sheet1!A1`. Sheet names are kept as they are, never quoted. */
export function cellKey(sheet: string, row: number, col: number): string {
  return `${sheet}!${formatAddress(row, col)}`;
}

export interface KeyParts {
  readonly sheet: string;
  readonly row: number;
  readonly col: number;
}

export function parseKey(key: string): KeyParts {
  const bang = key.lastIndexOf('!');
  if (bang <= 0) {
    throw new SheetError('invalid_address', `'${key}' is not a sheet-qualified address`);
  }
  const ref = parseCellRef(key.slice(bang + 1));
  return { sheet: key.slice(0, bang), row: ref.row, col: ref.col };
}

/** Sorts keys by sheet (as `sheetIndex` ranks them), then row, then column. */
export function compareKeys(a: KeyParts, b: KeyParts, sheetIndex: (sheet: string) => number): number {
  return sheetIndex(a.sheet) - sheetIndex(b.sheet) || a.row - b.row || a.col - b.col;
}
