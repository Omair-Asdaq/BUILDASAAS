import { SqlError } from '../errors.js';
import type { Scope } from '../eval/scope.js';
import { checkAggregateCall, isAggregate } from '../functions/aggregates.js';
import type { FunctionRegistry } from '../functions/registry.js';
import type { Expr } from '../parser/ast.js';

/**
 * Checks an expression before any row is read: every column resolves and every function exists and is
 * called with a number of arguments it takes. A query over an empty table is refused like any other.
 * Aggregates are refused unless `allowAggregates`, and never inside another aggregate.
 */
export function validateExpr(expr: Expr, scope: Scope, functions: FunctionRegistry, allowAggregates = false): void {
  switch (expr.kind) {
    case 'literal':
    case 'parameter':
      return;
    case 'column':
      scope.resolve(expr.table, expr.name);
      return;
    case 'unary':
      validateExpr(expr.operand, scope, functions, allowAggregates);
      return;
    case 'binary':
      validateExpr(expr.left, scope, functions, allowAggregates);
      validateExpr(expr.right, scope, functions, allowAggregates);
      return;
    case 'is_null':
      validateExpr(expr.operand, scope, functions, allowAggregates);
      return;
    case 'between':
      validateExpr(expr.operand, scope, functions, allowAggregates);
      validateExpr(expr.low, scope, functions, allowAggregates);
      validateExpr(expr.high, scope, functions, allowAggregates);
      return;
    case 'in_list':
      validateExpr(expr.operand, scope, functions, allowAggregates);
      for (const item of expr.items) {
        validateExpr(item, scope, functions, allowAggregates);
      }
      return;
    case 'like':
      validateExpr(expr.operand, scope, functions, allowAggregates);
      validateExpr(expr.pattern, scope, functions, allowAggregates);
      return;
    case 'case':
      if (expr.operand !== null) {
        validateExpr(expr.operand, scope, functions, allowAggregates);
      }
      for (const branch of expr.whens) {
        validateExpr(branch.when, scope, functions, allowAggregates);
        validateExpr(branch.then, scope, functions, allowAggregates);
      }
      if (expr.otherwise !== null) {
        validateExpr(expr.otherwise, scope, functions, allowAggregates);
      }
      return;
    case 'call': {
      if (isAggregate(expr)) {
        if (!allowAggregates) {
          throw new SqlError('misuse_of_aggregate', `${expr.name} cannot be used here`, expr.span.start);
        }
        checkAggregateCall(expr);
        for (const arg of expr.args) {
          validateExpr(arg, scope, functions, false);
        }
        return;
      }
      if (expr.star || expr.distinct) {
        throw new SqlError('wrong_arguments', `only an aggregate takes * or DISTINCT, not ${expr.name}`, expr.span.start);
      }
      const fn = functions.get(expr.name);
      functions.checkArity(fn, expr.args.length);
      for (const arg of expr.args) {
        validateExpr(arg, scope, functions, allowAggregates);
      }
      return;
    }
    default:
      throw new SqlError('unsupported', 'unknown expression');
  }
}
