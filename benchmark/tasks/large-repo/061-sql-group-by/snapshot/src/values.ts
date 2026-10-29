import { SqlError } from './errors.js';

/** A SQL value as the engine holds it. Integers and reals are both `number`; the type says which. */
export type SqlValue = number | string | boolean | null;

export type ValueType = 'integer' | 'real' | 'text' | 'boolean' | 'null';

/**
 * A number's SQL type is carried by the value itself: a whole number is an integer unless it was produced as
 * a real. Reals that happen to be whole are kept as `Real` wrappers so `2.0` stays a real.
 */
export class Real {
  constructor(readonly value: number) {}

  toString(): string {
    return Number.isInteger(this.value) ? `${this.value}.0` : String(this.value);
  }
}

export type Value = SqlValue | Real;

export function typeOf(value: Value): ValueType {
  if (value === null) {
    return 'null';
  }
  if (value instanceof Real) {
    return 'real';
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) ? 'integer' : 'real';
  }
  if (typeof value === 'string') {
    return 'text';
  }
  return 'boolean';
}

/** The number a numeric value holds, or `null` when it is not numeric. */
export function numeric(value: Value): number | null {
  if (value instanceof Real) {
    return value.value;
  }
  return typeof value === 'number' ? value : null;
}

export function isNumeric(value: Value): boolean {
  return numeric(value) !== null;
}

/** A real result: whole reals stay reals. */
export function real(value: number): Value {
  return Number.isInteger(value) ? new Real(value) : value;
}

/** What a caller sees: reals unwrapped to plain numbers. */
export function plain(value: Value): SqlValue {
  return value instanceof Real ? value.value : value;
}

function typeRank(value: Value): number {
  switch (typeOf(value)) {
    case 'null':
      return 0;
    case 'integer':
    case 'real':
      return 1;
    case 'text':
      return 2;
    default:
      return 3;
  }
}

/** Code-point order, not locale order: `'B' < 'a'`. */
export function compareText(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] as string).codePointAt(0)! - (right[index] as string).codePointAt(0)!;
    if (difference !== 0) {
      return Math.sign(difference);
    }
  }
  return Math.sign(left.length - right.length);
}

/**
 * The total order `ORDER BY` uses: `NULL` lowest, then numbers, texts, booleans. Two numbers compare by
 * value whatever their type.
 */
export function compareValues(a: Value, b: Value): number {
  const rankDifference = typeRank(a) - typeRank(b);
  if (rankDifference !== 0) {
    return Math.sign(rankDifference);
  }
  if (a === null || b === null) {
    return 0;
  }
  const left = numeric(a);
  const right = numeric(b);
  if (left !== null && right !== null) {
    return Math.sign(left - right);
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return compareText(a, b);
  }
  return Number(a) - Number(b);
}

/** SQL `=`: `NULL` when either side is `NULL`; numbers by value; otherwise only values of the same type. */
export function sqlEquals(a: Value, b: Value): boolean | null {
  if (a === null || b === null) {
    return null;
  }
  const left = numeric(a);
  const right = numeric(b);
  if (left !== null || right !== null) {
    return left !== null && right !== null && left === right;
  }
  return typeof a === typeof b && a === b;
}

/** Whether two values are the same for `DISTINCT`: like `=`, except that `NULL` is the same as `NULL`. */
export function sameValue(a: Value, b: Value): boolean {
  if (a === null || b === null) {
    return a === null && b === null;
  }
  return sqlEquals(a, b) === true;
}

/** A key that is equal for exactly the values `sameValue` calls the same. */
export function valueKey(value: Value): string {
  const number = numeric(value);
  if (number !== null) {
    return `n:${number}`;
  }
  if (value === null) {
    return 'null';
  }
  return `${typeof value}:${String(value)}`;
}

/** `WHERE`'s reading of a value: only `true` keeps a row. A non-boolean condition is a type error. */
export function truth(value: Value): boolean | null {
  if (value === null || typeof value === 'boolean') {
    return value;
  }
  throw new SqlError('type_error', `a condition must be true, false or NULL, not ${typeOf(value)}`);
}

/** How a value is printed in results and in `EXPLAIN`. */
export function formatValue(value: Value): string {
  if (value === null) {
    return 'NULL';
  }
  if (value instanceof Real) {
    return value.toString();
  }
  if (typeof value === 'string') {
    return value;
  }
  return String(value);
}
