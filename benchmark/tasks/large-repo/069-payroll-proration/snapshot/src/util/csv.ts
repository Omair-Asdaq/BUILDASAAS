import { PayError } from '../errors.js';

/**
 * Rows of a CSV text: comma-separated, fields optionally in double quotes (a quote inside written twice),
 * `\n` or `\r\n` line ends. Blank lines are skipped.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  const endField = () => {
    row.push(wasQuoted ? field : field.trim());
    field = '';
    wasQuoted = false;
  };
  const endRow = () => {
    endField();
    if (row.length > 1 || row[0] !== '') {
      rows.push(row);
    }
    row = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field.trim() === '') {
      quoted = true;
      wasQuoted = true;
      field = '';
    } else if (char === ',') {
      endField();
    } else if (char === '\n') {
      endRow();
    } else if (char !== '\r') {
      field += char;
    }
  }
  if (quoted) {
    throw new PayError('invalid_input', 'a quoted field is not closed');
  }
  if (field !== '' || row.length > 0) {
    endRow();
  }
  return rows;
}

/** One CSV line: fields with a comma, quote or line break are quoted. */
export function formatCsvRow(fields: readonly (string | number)[]): string {
  return fields
    .map((value) => {
      const text = String(value);
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    })
    .join(',');
}

/** Rows as objects keyed by the header row; every row must have the header's number of fields. */
export function csvRecords(text: string, required: readonly string[]): { line: number; record: Record<string, string> }[] {
  const rows = parseCsv(text);
  const header = rows[0];
  if (header === undefined) {
    return [];
  }
  const missing = required.filter((name) => !header.includes(name));
  if (missing.length > 0) {
    throw new PayError('invalid_input', `the header has no ${missing.join(', ')}`);
  }
  return rows.slice(1).map((row, index) => {
    if (row.length !== header.length) {
      throw new PayError('invalid_input', `line ${index + 2} has ${row.length} fields, the header ${header.length}`);
    }
    return { line: index + 2, record: Object.fromEntries(header.map((name, column) => [name, row[column] as string])) };
  });
}
