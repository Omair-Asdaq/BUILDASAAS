export interface CsvRow {
  /** The line of the file the row is on, 1-based: the header is line 1. */
  readonly line: number;
  readonly fields: readonly string[];
}

/**
 * Splits CSV text into rows of fields. Lines end in `\n` or `\r\n`, fields are separated by commas, and a
 * blank line is skipped (but counted, so line numbers match the file). A leading byte order mark is ignored.
 * Fields are returned exactly as written; cleaning them is the importer's job.
 */
export function parseCsv(text: string): CsvRow[] {
  const rows: CsvRow[] = [];
  const lines = text.replace(/^﻿/, '').split('\n');
  lines.forEach((raw, index) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.trim() === '') {
      return;
    }
    rows.push({ line: index + 1, fields: line.split(',') });
  });
  return rows;
}
