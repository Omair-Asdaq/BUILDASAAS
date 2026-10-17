import { SqlError } from '../errors.js';
import type { Scope } from '../eval/scope.js';
import { isAggregate } from '../functions/aggregates.js';
import type { CallExpr, Expr } from '../parser/ast.js';
import { typeOf, valueKey } from '../values.js';

/** An expression's direct sub-expressions. */
export function children(expr: Expr): Expr[] {
  switch (expr.kind) {
    case 'unary':
      return [expr.operand];
    case 'binary':
      return [expr.left, expr.right];
    case 'is_null':
      return [expr.operand];
    case 'between':
      return [expr.operand, expr.low, expr.high];
    case 'in_list':
      return [expr.operand, ...expr.items];
    case 'like':
      return [expr.operand, expr.pattern];
    case 'case':
      return [
        ...(expr.operand === null ? [] : [expr.operand]),
        ...expr.whens.flatMap((branch) => [branch.when, branch.then]),
        ...(expr.otherwise === null ? [] : [expr.otherwise]),
      ];
    case 'call':
      return [...expr.args];
    default:
      return [];
  }
}

export function containsAggregate(expr: Expr): boolean {
  return isAggregate(expr) || children(expr).some(containsAggregate);
}

/**
 * Collects the outermost aggregates of an expression into `into`. An aggregate inside another is refused:
 * there is no group to aggregate the inner one over.
 */
export function collectAggregates(expr: Expr, into: CallExpr[]): void {
  if (expr.kind === 'call' && isAggregate(expr)) {
    if (expr.args.some(containsAggregate)) {
      throw new SqlError('misuse_of_aggregate', `an aggregate cannot be inside ${expr.name}`, expr.span.start);
    }
    into.push(expr);
    return;
  }
  for (const child of children(expr)) {
    collectAggregates(child, into);
  }
}

/**
 * A canonical key for an expression: equal for two expressions of the same shape whose columns resolve to the
 * same column of the same table, whatever their spelling (`o.customer` and `customer`) or spacing.
 */
export function exprKey(expr: Expr, scope: Scope): string {
  const key = (child: Expr): string => exprKey(child, scope);
  switch (expr.kind) {
    case 'literal':
      return `lit:${typeOf(expr.value)}:${valueKey(expr.value)}`;
    case 'parameter':
      return `param:${expr.index}`;
    case 'column': {
      const binding = scope.resolve(expr.table, expr.name);
      return `col:${binding.source}.${binding.column}`;
    }
    case 'unary':
      return `${expr.op}(${key(expr.operand)})`;
    case 'binary':
      return `(${key(expr.left)} ${expr.op} ${key(expr.right)})`;
    case 'is_null':
      return `isnull${expr.negated ? '!' : ''}(${key(expr.operand)})`;
    case 'between':
      return `between${expr.negated ? '!' : ''}(${key(expr.operand)},${key(expr.low)},${key(expr.high)})`;
    case 'in_list':
      return `in${expr.negated ? '!' : ''}(${key(expr.operand)};${expr.items.map(key).join(',')})`;
    case 'like':
      return `like${expr.negated ? '!' : ''}(${key(expr.operand)},${key(expr.pattern)})`;
    case 'case':
      return `case(${expr.operand === null ? '-' : key(expr.operand)};${expr.whens
        .map((branch) => `${key(branch.when)}:${key(branch.then)}`)
        .join(',')};${expr.otherwise === null ? '-' : key(expr.otherwise)})`;
    case 'call':
      return `${expr.name}${expr.distinct ? ' distinct' : ''}(${expr.star ? '*' : expr.args.map(key).join(',')})`;
  }
}

/** Whether two expressions are the same expression (see `exprKey`). */
export function sameExpr(a: Expr, b: Expr, scope: Scope): boolean {
  return exprKey(a, scope) === exprKey(b, scope);
}

/**
 * Refuses an expression of a grouped query that reads a row the group does not determine: it may use
 * aggregates, expressions identical to a grouping expression, and anything built from those.
 */
export function assertGrouped(expr: Expr, groupBy: readonly Expr[], scope: Scope): void {
  if (isAggregate(expr) || groupBy.some((group) => sameExpr(group, expr, scope))) {
    return;
  }
  if (expr.kind === 'column') {
    const name = expr.table === null ? expr.name : `${expr.table}.${expr.name}`;
    throw new SqlError('not_grouped', `${name} must appear in GROUP BY or be used inside an aggregate`, expr.span.start);
  }
  for (const child of children(expr)) {
    assertGrouped(child, groupBy, scope);
  }
}
