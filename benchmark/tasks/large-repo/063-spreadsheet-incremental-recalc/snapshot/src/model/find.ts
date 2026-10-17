import { formatAddress, quoteSheet } from '../address/a1.js';
import type { Input } from './input.js';
import type { Workbook } from './workbook.js';

export interface FindOptions {
  readonly matchCase?: boolean;
  /** Search formulas' text too (by default only values are searched). */
  readonly inFormulas?: boolean;
}

/** The cells, sheet-qualified and in workbook order, whose value (or formula) contains `text`. */
export function find(workbook: Workbook, text: string, options: FindOptions = {}): string[] {
  const needle = options.matchCase ? text : text.toLowerCase();
  const out: string[] = [];
  for (const sheet of workbook.sheetNames()) {
    for (const { row, col, cell } of workbook.sheet(sheet).entries()) {
      const haystack = cell.formula !== null && options.inFormulas ? cell.input : typeof cell.value === 'string' ? cell.value : String(cell.value ?? '');
      if ((options.matchCase ? haystack : haystack.toLowerCase()).includes(needle)) {
        out.push(`${sheet}!${formatAddress(row, col)}`);
      }
    }
  }
  return out;
}

/** Replaces `text` in every input that holds it (formulas included), as one edit; returns how many cells changed. */
export function replace(workbook: Workbook, text: string, replacement: string): number {
  if (text === '') {
    return 0;
  }
  const entries: [string, Input][] = [];
  for (const sheet of workbook.sheetNames()) {
    for (const { row, col, cell } of workbook.sheet(sheet).entries()) {
      if (cell.input.includes(text)) {
        entries.push([`${quoteSheet(sheet)}!${formatAddress(row, col)}`, cell.input.split(text).join(replacement)]);
      }
    }
  }
  if (entries.length > 0) {
    workbook.setCells(entries);
  }
  return entries.length;
}
