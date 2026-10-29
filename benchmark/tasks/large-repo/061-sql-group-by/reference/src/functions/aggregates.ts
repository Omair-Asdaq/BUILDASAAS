import { SqlError } from '../errors.js';
import type { CallExpr, Expr } from '../parser/ast.js';
import { compareValues, numeric, real, typeOf, valueKey } from '../values.js';
import type { Value } from '../values.js';

/** The aggregate functions, upper-cased. They are not in the scalar registry: they read a group, not a row. */
export const AGGREGATE_NAMES: ReadonlySet<string> = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX']);

/** Whether an expression is a call to an aggregate. Not a type guard: callers narrow by `kind` themselves. */
export function isAggregate(expr: Expr): boolean {
  return expr.kind === 'call' && AGGREGATE_NAMES.has(expr.name);
}

/** `COUNT(*)`, or exactly one argument; `*` is only for COUNT, and never with DISTINCT. */
export function checkAggregateCall(call: CallExpr): void {
  if (call.star) {
    if (call.name !== 'COUNT' || call.distinct) {
      throw new SqlError('wrong_arguments', `${call.name}(*) is not an aggregate; only COUNT(*) is`, call.span.start);
    }
    return;
  }
  if (call.args.length !== 1) {
    throw new SqlError('wrong_arguments', `${call.name} takes 1 argument(s), not ${call.args.length}`, call.span.start);
  }
}

/** One aggregate's running state over one group. */
export interface Accumulator {
  add(value: Value): void;
  result(): Value;
}

function number(name: string, value: Value): number {
  const result = numeric(value);
  if (result === null) {
    throw new SqlError('type_error', `${name} adds numbers, not a ${typeOf(value)}`);
  }
  return result;
}

/**
 * A fresh accumulator for `call`. `NULL` is skipped by every aggregate but COUNT(*), which counts rows;
 * with DISTINCT, a value already seen (as `=` sees it) is skipped too.
 */
export function accumulator(call: CallExpr): Accumulator {
  const seen = call.distinct ? new Set<string>() : null;
  const accept = (value: Value): boolean => {
    if (value === null) {
      return false;
    }
    if (seen !== null) {
      const key = valueKey(value);
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
    }
    return true;
  };
  switch (call.name) {
    case 'COUNT': {
      let count = 0;
      return {
        add: (value) => {
          if (call.star || accept(value)) {
            count += 1;
          }
        },
        result: () => count,
      };
    }
    case 'SUM': {
      let total = 0;
      let any = false;
      let isReal = false;
      return {
        add: (value) => {
          if (!accept(value)) {
            return;
          }
          total += number('SUM', value);
          any = true;
          isReal = isReal || typeOf(value) === 'real';
        },
        result: () => (!any ? null : isReal ? real(total) : total),
      };
    }
    case 'AVG': {
      let total = 0;
      let count = 0;
      return {
        add: (value) => {
          if (!accept(value)) {
            return;
          }
          total += number('AVG', value);
          count += 1;
        },
        result: () => (count === 0 ? null : real(total / count)),
      };
    }
    case 'MIN':
    case 'MAX': {
      let best: Value = null;
      const wanted = call.name === 'MIN' ? -1 : 1;
      return {
        add: (value) => {
          if (!accept(value)) {
            return;
          }
          if (best === null || compareValues(value, best) === wanted) {
            best = value;
          }
        },
        result: () => best,
      };
    }
    default:
      throw new SqlError('unknown_function', `no aggregate named ${call.name}`);
  }
}
