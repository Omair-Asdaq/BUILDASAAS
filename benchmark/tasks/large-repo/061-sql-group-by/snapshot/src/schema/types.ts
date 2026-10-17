import { SqlError } from '../errors.js';
import { Real, numeric, real, typeOf } from '../values.js';
import type { Value } from '../values.js';

/** A column's declared type. */
export type ColumnType = 'INTEGER' | 'REAL' | 'TEXT' | 'BOOLEAN';

export const COLUMN_TYPES: readonly ColumnType[] = ['INTEGER', 'REAL', 'TEXT', 'BOOLEAN'];

/** Accepts the usual aliases: `INT`, `BIGINT`, `FLOAT`, `DOUBLE`, `VARCHAR(n)`, `BOOL`, … */
export function parseColumnType(name: string): ColumnType {
  const upper = name.toUpperCase().replace(/\(.*\)$/, '');
  switch (upper) {
    case 'INTEGER':
    case 'INT':
    case 'BIGINT':
    case 'SMALLINT':
      return 'INTEGER';
    case 'REAL':
    case 'FLOAT':
    case 'DOUBLE':
    case 'NUMERIC':
    case 'DECIMAL':
      return 'REAL';
    case 'TEXT':
    case 'VARCHAR':
    case 'CHAR':
    case 'STRING':
      return 'TEXT';
    case 'BOOLEAN':
    case 'BOOL':
      return 'BOOLEAN';
    default:
      throw new SqlError('syntax_error', `unknown column type '${name}'`);
  }
}

/**
 * A value as a column of `type` stores it. `NULL` passes (the NOT NULL check is the table's). An integer
 * goes into a REAL column as a real; a real with no fraction goes into an INTEGER column as an integer; any
 * other mismatch is refused.
 */
export function coerce(value: Value, type: ColumnType, column: string): Value {
  if (value === null) {
    return null;
  }
  const actual = typeOf(value);
  switch (type) {
    case 'INTEGER': {
      const number = numeric(value);
      if (number !== null && Number.isInteger(number)) {
        return number;
      }
      break;
    }
    case 'REAL': {
      const number = numeric(value);
      if (number !== null) {
        return value instanceof Real ? value : real(number);
      }
      break;
    }
    case 'TEXT':
      if (actual === 'text') {
        return value;
      }
      break;
    case 'BOOLEAN':
      if (actual === 'boolean') {
        return value;
      }
      break;
  }
  throw new SqlError('type_error', `column ${column} is ${type}; cannot store a ${actual}`);
}
