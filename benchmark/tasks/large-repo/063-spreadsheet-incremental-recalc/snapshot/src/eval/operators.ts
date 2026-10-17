import type { BinaryOperator } from '../formula/ast.js';
import { compareValues, errorValue, isError, toNumber, toText } from '../values.js';
import type { CellValue } from '../values.js';

/** An empty cell compared with a value acts as that value's kind of nothing: 0, `""` or `FALSE`. */
function filled(value: CellValue, other: CellValue): CellValue {
  if (value !== null) {
    return value;
  }
  if (typeof other === 'string') {
    return '';
  }
  if (typeof other === 'boolean') {
    return false;
  }
  return 0;
}

function arithmetic(op: '+' | '-' | '*' | '/' | '^', left: number, right: number): CellValue {
  switch (op) {
    case '+':
      return left + right;
    case '-':
      return left - right;
    case '*':
      return left * right;
    case '/':
      return right === 0 ? errorValue('#DIV/0!') : left / right;
    case '^': {
      const result = left ** right;
      return Number.isFinite(result) ? result : errorValue('#NUM!');
    }
  }
}

/** A binary operation; an error on the left wins, then one on the right. */
export function applyBinary(op: BinaryOperator, left: CellValue, right: CellValue): CellValue {
  if (isError(left)) {
    return left;
  }
  if (isError(right)) {
    return right;
  }
  switch (op) {
    case '&': {
      const a = toText(left);
      const b = toText(right);
      return isError(a) ? a : isError(b) ? b : a + b;
    }
    case '=':
    case '<>':
    case '<':
    case '>':
    case '<=':
    case '>=': {
      const order = compareValues(filled(left, right), filled(right, left));
      switch (op) {
        case '=':
          return order === 0;
        case '<>':
          return order !== 0;
        case '<':
          return order < 0;
        case '>':
          return order > 0;
        case '<=':
          return order <= 0;
        default:
          return order >= 0;
      }
    }
    default: {
      const a = toNumber(left);
      const b = toNumber(right);
      if (isError(a)) {
        return a;
      }
      if (isError(b)) {
        return b;
      }
      return arithmetic(op, a, b);
    }
  }
}

export function applyUnary(op: '-' | '+', value: CellValue): CellValue {
  const number = toNumber(value);
  if (isError(number)) {
    return number;
  }
  return op === '-' ? -number : number;
}

export function applyPercent(value: CellValue): CellValue {
  const number = toNumber(value);
  return isError(number) ? number : number / 100;
}
