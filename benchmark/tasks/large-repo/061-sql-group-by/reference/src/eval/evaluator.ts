import { SqlError } from '../errors.js';
import { isAggregate } from '../functions/aggregates.js';
import type { FunctionRegistry } from '../functions/registry.js';
import type { Expr } from '../parser/ast.js';
import { compareValues, isNumeric, sqlEquals, truth, typeOf } from '../values.js';
import type { Value } from '../values.js';
import { arithmetic, concat, negate } from './arithmetic.js';
import { like } from './like.js';
import { readColumn } from './scope.js';
import type { Frame, Scope } from './scope.js';

/** Everything an expression may read while it is evaluated. */
export interface EvalContext {
  readonly scope: Scope;
  readonly frame: Frame;
  readonly params: readonly Value[];
  readonly functions: FunctionRegistry;
  /** In a grouped query, each aggregate's value for the current group. */
  readonly aggregates?: ReadonlyMap<Expr, Value>;
}

function and(left: boolean | null, right: () => boolean | null): boolean | null {
  if (left === false) {
    return false;
  }
  const other = right();
  if (other === false) {
    return false;
  }
  return left === null || other === null ? null : true;
}

function or(left: boolean | null, right: () => boolean | null): boolean | null {
  if (left === true) {
    return true;
  }
  const other = right();
  if (other === true) {
    return true;
  }
  return left === null || other === null ? null : false;
}

function compare(op: string, left: Value, right: Value): boolean | null {
  if (left === null || right === null) {
    return null;
  }
  if (op === '=') {
    return sqlEquals(left, right);
  }
  if (op === '<>') {
    const equal = sqlEquals(left, right);
    return equal === null ? null : !equal;
  }
  // Numbers compare with numbers whatever their type; anything else only with its own type.
  const leftNumeric = isNumeric(left);
  if (leftNumeric !== isNumeric(right) || (!leftNumeric && typeOf(left) !== typeOf(right))) {
    throw new SqlError('type_error', `cannot compare ${typeOf(left)} with ${typeOf(right)}`);
  }
  const order = compareValues(left, right);
  switch (op) {
    case '<':
      return order < 0;
    case '<=':
      return order <= 0;
    case '>':
      return order > 0;
    default:
      return order >= 0;
  }
}

/** Evaluates an expression for one frame. Column references are resolved through the context's scope. */
export function evaluate(expr: Expr, context: EvalContext): Value {
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'parameter': {
      if (expr.index >= context.params.length) {
        throw new SqlError('wrong_parameter_count', `parameter ${expr.index + 1} was not given`);
      }
      return context.params[expr.index] ?? null;
    }
    case 'column':
      return readColumn(context.frame, context.scope.resolve(expr.table, expr.name));
    case 'unary': {
      const value = evaluate(expr.operand, context);
      if (expr.op === 'NOT') {
        const condition = truth(value);
        return condition === null ? null : !condition;
      }
      return expr.op === 'NEG' ? negate(value) : value;
    }
    case 'binary': {
      if (expr.op === 'AND') {
        return and(truth(evaluate(expr.left, context)), () => truth(evaluate(expr.right, context)));
      }
      if (expr.op === 'OR') {
        return or(truth(evaluate(expr.left, context)), () => truth(evaluate(expr.right, context)));
      }
      const left = evaluate(expr.left, context);
      const right = evaluate(expr.right, context);
      if (expr.op === '||') {
        return concat(left, right);
      }
      if (expr.op === '+' || expr.op === '-' || expr.op === '*' || expr.op === '/' || expr.op === '%') {
        return arithmetic(expr.op, left, right);
      }
      return compare(expr.op, left, right);
    }
    case 'is_null': {
      const isNull = evaluate(expr.operand, context) === null;
      return expr.negated ? !isNull : isNull;
    }
    case 'between': {
      const value = evaluate(expr.operand, context);
      const low = compare('>=', value, evaluate(expr.low, context));
      const result = and(low, () => compare('<=', value, evaluate(expr.high, context)));
      return result === null ? null : expr.negated ? !result : result;
    }
    case 'in_list': {
      const value = evaluate(expr.operand, context);
      if (value === null) {
        return null;
      }
      let sawNull = false;
      for (const item of expr.items) {
        const equal = sqlEquals(value, evaluate(item, context));
        if (equal === true) {
          return !expr.negated;
        }
        if (equal === null) {
          sawNull = true;
        }
      }
      return sawNull ? null : expr.negated;
    }
    case 'like': {
      const value = evaluate(expr.operand, context);
      const pattern = evaluate(expr.pattern, context);
      if (value === null || pattern === null) {
        return null;
      }
      if (typeof value !== 'string' || typeof pattern !== 'string') {
        throw new SqlError('type_error', 'LIKE compares texts');
      }
      const matched = like(value, pattern);
      return expr.negated ? !matched : matched;
    }
    case 'case': {
      const subject = expr.operand === null ? undefined : evaluate(expr.operand, context);
      for (const branch of expr.whens) {
        const hit =
          subject === undefined
            ? truth(evaluate(branch.when, context)) === true
            : sqlEquals(subject, evaluate(branch.when, context)) === true;
        if (hit) {
          return evaluate(branch.then, context);
        }
      }
      return expr.otherwise === null ? null : evaluate(expr.otherwise, context);
    }
    case 'call': {
      if (isAggregate(expr)) {
        const value = context.aggregates?.get(expr);
        if (value === undefined) {
          throw new SqlError('misuse_of_aggregate', `${expr.name} is used where no group is aggregated`, expr.span.start);
        }
        return value;
      }
      const fn = context.functions.get(expr.name);
      context.functions.checkArity(fn, expr.args.length);
      return fn.call(expr.args.map((arg) => evaluate(arg, context)));
    }
  }
}

/** Every column reference in an expression, in the order they appear. */
export function columnsOf(expr: Expr): { table: string | null; name: string }[] {
  const out: { table: string | null; name: string }[] = [];
  const visit = (node: Expr): void => {
    switch (node.kind) {
      case 'column':
        out.push({ table: node.table, name: node.name });
        return;
      case 'unary':
        visit(node.operand);
        return;
      case 'binary':
        visit(node.left);
        visit(node.right);
        return;
      case 'is_null':
        visit(node.operand);
        return;
      case 'between':
        visit(node.operand);
        visit(node.low);
        visit(node.high);
        return;
      case 'in_list':
        visit(node.operand);
        node.items.forEach(visit);
        return;
      case 'like':
        visit(node.operand);
        visit(node.pattern);
        return;
      case 'case':
        if (node.operand !== null) {
          visit(node.operand);
        }
        for (const branch of node.whens) {
          visit(branch.when);
          visit(branch.then);
        }
        if (node.otherwise !== null) {
          visit(node.otherwise);
        }
        return;
      case 'call':
        node.args.forEach(visit);
        return;
      default:
        return;
    }
  };
  visit(expr);
  return out;
}
