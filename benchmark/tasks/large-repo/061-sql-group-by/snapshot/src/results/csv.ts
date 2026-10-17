import { SqlError } from '../errors.js';
import type { Database } from '../database.js';
import { formatValue } from '../values.js';
import type { SqlValue } from '../values.js';
import type { ResultSet } from './result-set.js';

function field(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** A result as CSV: a header row, then one row per result row; `NULL` is an empty field. */
export function toCsv(result: ResultSet): string {
  const lines = [result.columns.map(field).join(',')];
  for (const row of result.rows) {
    lines.push(row.map((value) => (value === null ? '' : field(formatValue(value)))).join(','));
  }
  return lines.join('\n');
}

/** CSV rows: quoted fields may hold commas, doubled quotes and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        value += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        value += char;
      }
    } else if (char === '"' && value === '') {
      quoted = true;
    } else if (char === ',') {
      row.push(value);
      value = '';
    } else if (char === '\n') {
      row.push(value.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      value = '';
    } else {
      value += char;
    }
  }
  if (quoted) {
    throw new SqlError('syntax_error', 'the CSV ends inside a quoted field');
  }
  if (value !== '' || row.length > 0) {
    row.push(value);
    rows.push(row);
  }
  return rows;
}

/**
 * Loads CSV rows into an existing table, the header naming the columns. Empty fields are `NULL`; numbers are
 * read as numbers when the column is numeric. All rows or none.
 */
export function importCsv(db: Database, table: string, text: string): number {
  const [header, ...rows] = parseCsv(text);
  if (header === undefined) {
    return 0;
  }
  const schema = db.catalog.get(table).schema;
  const types = header.map((name) => schema.columns.find((column) => column.name.toLowerCase() === name.trim().toLowerCase())?.type);
  const values: SqlValue[][] = rows.map((cells) =>
    cells.map((cell, index) => {
      if (cell === '') {
        return null;
      }
      const type = types[index];
      if (type === 'INTEGER' || type === 'REAL') {
        const number = Number(cell);
        if (Number.isNaN(number)) {
          throw new SqlError('type_error', `'${cell}' is not a number`);
        }
        return number;
      }
      if (type === 'BOOLEAN') {
        return cell.toLowerCase() === 'true';
      }
      return cell;
    }),
  );
  const placeholders = `(${header.map(() => '?').join(', ')})`;
  const sql = `INSERT INTO ${table} (${header.map((name) => name.trim()).join(', ')}) VALUES ${values.map(() => placeholders).join(', ')}`;
  return values.length === 0 ? 0 : db.run(sql, values.flat());
}
