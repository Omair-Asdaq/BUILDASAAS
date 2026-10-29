import { SqlError } from '../errors.js';
import type { Scope } from '../eval/scope.js';
import type { FunctionRegistry } from '../functions/registry.js';
import type { Expr } from '../parser/ast.js';

/**
 * Checks an expression before any row is read: every column resolves and every function exists and is
 * called with a number of arguments it takes. A query over an empty table is refused like any other.
 */
export function validateExpr(expr: Expr, scope: Scope, functions: FunctionRegistry): void {
  switch (expr.kind) {
    case 'literal':
    case 'parameter':
      return;
    case 'column':
      scope.resolve(expr.table, expr.name);
      return;
    case 'unary':
      validateExpr(expr.operand, scope, functions);
      return;
    case 'binary':
      validateExpr(expr.left, scope, functions);
      validateExpr(expr.right, scope, functions);
      return;
    case 'is_null':
      validateExpr(expr.operand, scope, functions);
      return;
    case 'between':
      validateExpr(expr.operand, scope, functions);
      validateExpr(expr.low, scope, functions);
      validateExpr(expr.high, scope, functions);
      return;
    case 'in_list':
      validateExpr(expr.operand, scope, functions);
      for (const item of expr.items) {
        validateExpr(item, scope, functions);
      }
      return;
    case 'like':
      validateExpr(expr.operand, scope, functions);
      validateExpr(expr.pattern, scope, functions);
      return;
    case 'case':
      if (expr.operand !== null) {
        validateExpr(expr.operand, scope, functions);
      }
      for (const branch of expr.whens) {
        validateExpr(branch.when, scope, functions);
        validateExpr(branch.then, scope, functions);
      }
      if (expr.otherwise !== null) {
        validateExpr(expr.otherwise, scope, functions);
      }
      return;
    case 'call': {
      const fn = functions.get(expr.name);
      functions.checkArity(fn, expr.args.length);
      for (const arg of expr.args) {
        validateExpr(arg, scope, functions);
      }
      return;
    }
    default:
      throw new SqlError('unsupported', 'unknown expression');
  }
}
