import { SheetError } from '../errors.js';
import { formatCellRef, parseCellRef, quoteSheet, splitSheet } from './a1.js';
import type { CellRef } from './a1.js';

/** A rectangle of cells; `start` is its top-left corner and `end` its bottom-right once normalized. */
export interface RangeRef {
  readonly sheet: string | null;
  readonly start: CellRef;
  readonly end: CellRef;
}

/** The same rectangle with `start` top-left and `end` bottom-right. */
export function normalizeRange(range: RangeRef): RangeRef {
  const top = Math.min(range.start.row, range.end.row);
  const bottom = Math.max(range.start.row, range.end.row);
  const left = Math.min(range.start.col, range.end.col);
  const right = Math.max(range.start.col, range.end.col);
  const startIsTop = range.start.row <= range.end.row;
  const startIsLeft = range.start.col <= range.end.col;
  return {
    sheet: range.sheet,
    start: { sheet: null, row: top, col: left, absRow: (startIsTop ? range.start : range.end).absRow, absCol: (startIsLeft ? range.start : range.end).absCol },
    end: { sheet: null, row: bottom, col: right, absRow: (startIsTop ? range.end : range.start).absRow, absCol: (startIsLeft ? range.end : range.start).absCol },
  };
}

/** Parses `A1:B2` or `Sheet2!A1:B2`; a single cell is a one-cell range. */
export function parseRangeRef(text: string): RangeRef {
  const { sheet, rest } = splitSheet(text.trim());
  const parts = rest.split(':');
  if (parts.length > 2 || parts.some((part) => part === '')) {
    throw new SheetError('invalid_range', `'${text}' is not a range`);
  }
  try {
    const start = parseCellRef(parts[0] ?? '');
    const end = parseCellRef(parts[1] ?? parts[0] ?? '');
    return normalizeRange({ sheet, start, end });
  } catch (error) {
    throw new SheetError('invalid_range', `'${text}' is not a range: ${(error as Error).message}`);
  }
}

export function formatRangeRef(range: RangeRef): string {
  const body = `${formatCellRef({ ...range.start, sheet: null })}:${formatCellRef({ ...range.end, sheet: null })}`;
  return range.sheet === null ? body : `${quoteSheet(range.sheet)}!${body}`;
}

export function rangeRows(range: RangeRef): number {
  return range.end.row - range.start.row + 1;
}

export function rangeColumns(range: RangeRef): number {
  return range.end.col - range.start.col + 1;
}

export function rangeSize(range: RangeRef): number {
  return rangeRows(range) * rangeColumns(range);
}

export function rangeContains(range: RangeRef, row: number, col: number): boolean {
  return row >= range.start.row && row <= range.end.row && col >= range.start.col && col <= range.end.col;
}

/** Every cell of the range, row by row. */
export function cellsOf(range: RangeRef): { row: number; col: number }[] {
  const out: { row: number; col: number }[] = [];
  for (let row = range.start.row; row <= range.end.row; row += 1) {
    for (let col = range.start.col; col <= range.end.col; col += 1) {
      out.push({ row, col });
    }
  }
  return out;
}

/** The smallest range holding both. */
export function unionRange(a: RangeRef, b: RangeRef): RangeRef {
  return normalizeRange({
    sheet: a.sheet,
    start: { ...a.start, row: Math.min(a.start.row, b.start.row), col: Math.min(a.start.col, b.start.col) },
    end: { ...a.end, row: Math.max(a.end.row, b.end.row), col: Math.max(a.end.col, b.end.col) },
  });
}
