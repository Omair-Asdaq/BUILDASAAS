import { SqlError } from '../errors.js';
import { formatValue, numeric, real, typeOf } from '../values.js';
import type { Value } from '../values.js';

function operands(op: string, left: Value, right: Value): { a: number; b: number; isReal: boolean } {
  const a = numeric(left);
  const b = numeric(right);
  if (a === null || b === null) {
    throw new SqlError('type_error', `cannot apply ${op} to ${typeOf(left)} and ${typeOf(right)}`);
  }
  return { a, b, isReal: typeOf(left) === 'real' || typeOf(right) === 'real' };
}

/** `+ - * / %` with SQL typing: integer op integer is an integer, anything with a real is a real. */
export function arithmetic(op: '+' | '-' | '*' | '/' | '%', left: Value, right: Value): Value {
  if (left === null || right === null) {
    return null;
  }
  const { a, b, isReal } = operands(op, left, right);
  switch (op) {
    case '+':
      return isReal ? real(a + b) : a + b;
    case '-':
      return isReal ? real(a - b) : a - b;
    case '*':
      return isReal ? real(a * b) : a * b;
    case '/':
      if (b === 0) {
        throw new SqlError('division_by_zero', 'division by zero');
      }
      return isReal ? real(a / b) : Math.trunc(a / b);
    case '%':
      if (b === 0) {
        throw new SqlError('division_by_zero', 'division by zero');
      }
      return isReal ? real(a % b) : a % b;
  }
}

export function negate(value: Value): Value {
  if (value === null) {
    return null;
  }
  const number = numeric(value);
  if (number === null) {
    throw new SqlError('type_error', `cannot negate a ${typeOf(value)}`);
  }
  return typeOf(value) === 'real' ? real(-number) : -number;
}

/** `||`: text concatenation, numbers and booleans written as `formatValue` writes them. */
export function concat(left: Value, right: Value): Value {
  if (left === null || right === null) {
    return null;
  }
  return `${formatValue(left)}${formatValue(right)}`;
}
