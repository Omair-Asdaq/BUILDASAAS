import type { RangeRef } from '../address/range.js';
import type { Node } from '../formula/ast.js';
import { isRangeArg, scalar } from '../functions/registry.js';
import type { Arg, FunctionContext, FunctionRegistry, RangeArg } from '../functions/registry.js';
import { errorValue } from '../values.js';
import type { CellValue } from '../values.js';
import { applyBinary, applyPercent, applyUnary } from './operators.js';

/** What a formula can see while it is evaluated. */
export interface EvalContext {
  /** The sheet the formula is on: references without a sheet are to it. */
  readonly sheet: string;
  readonly functions: FunctionRegistry;
  readonly fn: FunctionContext;
  hasSheet(sheet: string): boolean;
  /** A cell's current value. */
  cell(sheet: string, row: number, col: number): CellValue;
  /** A named range; `null` when no such name is defined. */
  name(name: string): { readonly sheet: string; readonly range: RangeRef } | null;
}

function readRange(sheet: string, range: RangeRef, context: EvalContext): RangeArg | CellValue {
  if (!context.hasSheet(sheet)) {
    return errorValue('#REF!');
  }
  const rows: CellValue[][] = [];
  for (let row = range.start.row; row <= range.end.row; row += 1) {
    const values: CellValue[] = [];
    for (let col = range.start.col; col <= range.end.col; col += 1) {
      values.push(context.cell(sheet, row, col));
    }
    rows.push(values);
  }
  return { kind: 'range', rows };
}

/** A node's value: a range stays a range, so functions can take it whole. */
export function evaluate(node: Node, context: EvalContext): Arg {
  switch (node.type) {
    case 'number':
    case 'string':
    case 'boolean':
      return node.value;
    case 'error':
      return errorValue(node.code);
    case 'cell': {
      const sheet = node.ref.sheet ?? context.sheet;
      return context.hasSheet(sheet) ? context.cell(sheet, node.ref.row, node.ref.col) : errorValue('#REF!');
    }
    case 'range':
      return readRange(node.ref.sheet ?? context.sheet, node.ref, context);
    case 'name': {
      const named = context.name(node.name);
      return named === null ? errorValue('#NAME?') : readRange(named.sheet, named.range, context);
    }
    case 'unary':
      return applyUnary(node.op, scalar(evaluate(node.operand, context)));
    case 'percent':
      return applyPercent(scalar(evaluate(node.operand, context)));
    case 'binary':
      return applyBinary(node.op, scalar(evaluate(node.left, context)), scalar(evaluate(node.right, context)));
    case 'call': {
      const fn = context.functions.get(node.name);
      if (fn === undefined) {
        return errorValue('#NAME?');
      }
      if (node.args.length < fn.minArgs || node.args.length > fn.maxArgs) {
        return errorValue('#VALUE!');
      }
      if (fn.lazy === true) {
        return fn.call(
          node.args.map((arg) => () => evaluate(arg, context)),
          context.fn,
        );
      }
      return fn.call(
        node.args.map((arg) => evaluate(arg, context)),
        context.fn,
      );
    }
  }
}

/** A formula's result for its cell: a one-cell range is that cell's value, a larger one is `#VALUE!`. */
export function evaluateFormula(node: Node, context: EvalContext): CellValue {
  const result = evaluate(node, context);
  return isRangeArg(result) ? scalar(result) : result;
}
