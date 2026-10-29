import type { CellRef } from '../address/a1.js';
import type { RangeRef } from '../address/range.js';
import type { ErrorCode } from '../values.js';

export type BinaryOperator = '+' | '-' | '*' | '/' | '^' | '&' | '=' | '<>' | '<' | '>' | '<=' | '>=';

export type Node =
  | { readonly type: 'number'; readonly value: number }
  | { readonly type: 'string'; readonly value: string }
  | { readonly type: 'boolean'; readonly value: boolean }
  | { readonly type: 'error'; readonly code: ErrorCode }
  | { readonly type: 'cell'; readonly ref: CellRef }
  | { readonly type: 'range'; readonly ref: RangeRef }
  /** A named range, as written. */
  | { readonly type: 'name'; readonly name: string }
  /** A function call; the name is upper-cased. */
  | { readonly type: 'call'; readonly name: string; readonly args: readonly Node[] }
  | { readonly type: 'unary'; readonly op: '-' | '+'; readonly operand: Node }
  | { readonly type: 'percent'; readonly operand: Node }
  | { readonly type: 'binary'; readonly op: BinaryOperator; readonly left: Node; readonly right: Node };

/** How tightly each binary operator binds: comparisons loosest, `^` tightest. */
export const PRECEDENCE: Readonly<Record<BinaryOperator, number>> = {
  '=': 10,
  '<>': 10,
  '<': 10,
  '>': 10,
  '<=': 10,
  '>=': 10,
  '&': 20,
  '+': 30,
  '-': 30,
  '*': 40,
  '/': 40,
  '^': 50,
};

export const PERCENT_PRECEDENCE = 60;
export const UNARY_PRECEDENCE = 70;

export function isBinaryOperator(text: string): text is BinaryOperator {
  return Object.prototype.hasOwnProperty.call(PRECEDENCE, text);
}
