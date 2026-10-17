import { renderExpr } from '../parser/render.js';
import type { TableSchema } from '../schema/schema.js';
import { formatValue } from '../values.js';
import type { Catalog } from './catalog.js';

export interface ColumnInfo {
  readonly position: number;
  readonly name: string;
  readonly type: string;
  readonly notNull: boolean;
  readonly primaryKey: boolean;
  readonly defaultValue: string | null;
}

/** A table's columns as `PRAGMA table_info` would list them. */
export function tableInfo(catalog: Catalog, name: string): ColumnInfo[] {
  return catalog.get(name).schema.columns.map((column, index) => ({
    position: index,
    name: column.name,
    type: column.type,
    notNull: column.notNull,
    primaryKey: column.primaryKey,
    defaultValue:
      column.defaultValue === null
        ? null
        : typeof column.defaultValue === 'string'
          ? renderExpr({ kind: 'literal', value: column.defaultValue, span: { start: 0, end: 0 } })
          : formatValue(column.defaultValue),
  }));
}

function quoteIdentifier(name: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name}"`;
}

/** The CREATE TABLE statement that would rebuild a table's schema. */
export function createStatement(schema: TableSchema): string {
  const columns = schema.columns.map((column) => {
    const parts = [quoteIdentifier(column.name), column.type];
    if (column.primaryKey) {
      parts.push('PRIMARY KEY');
    } else if (column.notNull) {
      parts.push('NOT NULL');
    }
    if (column.defaultValue !== null) {
      parts.push(
        'DEFAULT',
        typeof column.defaultValue === 'string'
          ? renderExpr({ kind: 'literal', value: column.defaultValue, span: { start: 0, end: 0 } })
          : formatValue(column.defaultValue),
      );
    }
    return parts.join(' ');
  });
  return `CREATE TABLE ${quoteIdentifier(schema.name)} (${columns.join(', ')})`;
}

/** Every table's CREATE TABLE statement, by table name. */
export function dumpSchema(catalog: Catalog): string[] {
  return catalog.names().map((name) => createStatement(catalog.get(name).schema));
}
