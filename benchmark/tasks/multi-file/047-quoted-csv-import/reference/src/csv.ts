export interface CsvRow {
  /** The line of the file the row starts on, 1-based: the header is line 1. */
  readonly line: number;
  readonly fields: readonly string[];
  /**
   * Why the row cannot be read, or absent when it can: `text after a closing quote`, or
   * `unterminated quoted field` (which takes in the rest of the file, so it is always the last row).
   */
  readonly problem?: string;
}

/**
 * Splits CSV text into rows of fields. Lines end in `\n` or `\r\n`, fields are separated by commas, and a
 * blank line is skipped (but counted, so line numbers match the file). A leading byte order mark is ignored.
 *
 * A field that starts with a double quote runs to the matching closing quote: inside it, a comma is part of
 * the value, `""` is one quote, and a line break is kept as `\n`. A quote anywhere else is an ordinary
 * character. Fields are returned exactly as written otherwise; cleaning them is the importer's job.
 */
export function parseCsv(text: string): CsvRow[] {
  const source = text.replace(/^﻿/, '');
  const rows: CsvRow[] = [];
  let line = 1;
  let rowLine = 1;
  let fields: string[] = [];
  let field = '';
  let problem: string | undefined;
  let index = 0;

  const endRow = (): void => {
    fields.push(field);
    const blank = fields.length === 1 && (fields[0] ?? '').trim() === '' && problem === undefined;
    if (!blank) {
      rows.push(problem === undefined ? { line: rowLine, fields } : { line: rowLine, fields, problem });
    }
    fields = [];
    field = '';
    problem = undefined;
  };

  while (index < source.length) {
    const char = source[index] ?? '';
    if (char === '"' && field === '') {
      // A quoted field: read to its closing quote.
      index += 1;
      let closed = false;
      while (index < source.length) {
        const inner = source[index] ?? '';
        if (inner === '"') {
          if (source[index + 1] === '"') {
            field += '"';
            index += 2;
            continue;
          }
          index += 1;
          closed = true;
          break;
        }
        if (inner === '\r' && source[index + 1] === '\n') {
          index += 1;
          continue;
        }
        if (inner === '\n') {
          line += 1;
        }
        field += inner;
        index += 1;
      }
      if (!closed) {
        problem = 'unterminated quoted field';
        endRow();
        return rows;
      }
      const next = source[index];
      if (next !== undefined && next !== ',' && next !== '\n' && !(next === '\r' && source[index + 1] === '\n')) {
        problem ??= 'text after a closing quote';
      }
      continue;
    }
    if (char === ',') {
      fields.push(field);
      field = '';
      index += 1;
      continue;
    }
    if (char === '\r' && source[index + 1] === '\n') {
      index += 1;
      continue;
    }
    if (char === '\n') {
      endRow();
      line += 1;
      rowLine = line;
      index += 1;
      continue;
    }
    field += char;
    index += 1;
  }
  if (field !== '' || fields.length > 0) {
    endRow();
  }
  return rows;
}

/** One CSV field as written: enclosed in quotes, with each quote doubled, when it holds a comma, quote or line break. */
export function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
