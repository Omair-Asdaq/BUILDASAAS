import { formatValue, plain } from '../values.js';
import type { SqlValue, Value } from '../values.js';

export interface ResultSet {
  readonly columns: readonly string[];
  readonly rows: readonly SqlValue[][];
}

export function resultSet(columns: readonly string[], rows: readonly Value[][]): ResultSet {
  return { columns: [...columns], rows: rows.map((row) => row.map(plain)) };
}

/** Rows as objects keyed by column name; a later column with the same name wins. */
export function toObjects(result: ResultSet): Record<string, SqlValue>[] {
  return result.rows.map((row) => {
    const object: Record<string, SqlValue> = {};
    result.columns.forEach((column, index) => {
      object[column] = row[index] ?? null;
    });
    return object;
  });
}

/** The first column of every row. */
export function column(result: ResultSet, index = 0): SqlValue[] {
  return result.rows.map((row) => row[index] ?? null);
}

/** A plain-text table, columns padded to their widest value. */
export function formatResult(result: ResultSet): string {
  const cells = [result.columns.map(String), ...result.rows.map((row) => row.map((value) => formatValue(value)))];
  const widths = result.columns.map((_, index) => Math.max(...cells.map((row) => (row[index] ?? '').length)));
  const line = (row: string[]): string => row.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join(' | ').trimEnd();
  return [line(cells[0] as string[]), widths.map((width) => '-'.repeat(width)).join('-+-'), ...cells.slice(1).map(line)].join('\n');
}
