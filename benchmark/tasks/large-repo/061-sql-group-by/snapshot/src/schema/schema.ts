import { SqlError } from '../errors.js';
import type { Value } from '../values.js';
import type { ColumnType } from './types.js';

export interface ColumnSchema {
  readonly name: string;
  readonly type: ColumnType;
  readonly notNull: boolean;
  readonly primaryKey: boolean;
  /** Stored when an INSERT leaves the column out. */
  readonly defaultValue: Value;
}

export interface TableSchema {
  readonly name: string;
  readonly columns: readonly ColumnSchema[];
}

/** Identifiers compare case-insensitively; a quoted one was kept as written and still matches that way. */
export function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function columnIndex(schema: TableSchema, name: string): number {
  const index = schema.columns.findIndex((column) => sameName(column.name, name));
  if (index === -1) {
    throw new SqlError('unknown_column', `table ${schema.name} has no column ${name}`);
  }
  return index;
}

export function makeSchema(name: string, columns: readonly ColumnSchema[]): TableSchema {
  const seen = new Set<string>();
  for (const column of columns) {
    const key = column.name.toLowerCase();
    if (seen.has(key)) {
      throw new SqlError('duplicate_column', `column ${column.name} appears twice in ${name}`);
    }
    seen.add(key);
  }
  if (columns.filter((column) => column.primaryKey).length > 1) {
    throw new SqlError('unsupported', `${name}: only a single-column primary key is supported`);
  }
  return { name, columns: [...columns] };
}

export function primaryKeyIndex(schema: TableSchema): number | null {
  const index = schema.columns.findIndex((column) => column.primaryKey);
  return index === -1 ? null : index;
}
