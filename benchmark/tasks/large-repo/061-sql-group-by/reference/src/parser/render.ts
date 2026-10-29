import { formatValue } from '../values.js';
import type { Expr } from './ast.js';

function quoteText(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * An expression as canonical SQL: upper-case keywords and function names, single spaces, parentheses
 * around every compound operand. Used where an expression has no text of its own, such as a default value.
 */
export function renderExpr(expr: Expr): string {
  switch (expr.kind) {
    case 'literal':
      return typeof expr.value === 'string' ? quoteText(expr.value) : formatValue(expr.value);
    case 'parameter':
      return '?';
    case 'column':
      return expr.table === null ? expr.name : `${expr.table}.${expr.name}`;
    case 'unary':
      return expr.op === 'NOT' ? `NOT ${wrap(expr.operand)}` : `${expr.op === 'NEG' ? '-' : '+'}${wrap(expr.operand)}`;
    case 'binary':
      return `${wrap(expr.left)} ${expr.op} ${wrap(expr.right)}`;
    case 'is_null':
      return `${wrap(expr.operand)} IS ${expr.negated ? 'NOT ' : ''}NULL`;
    case 'between':
      return `${wrap(expr.operand)} ${expr.negated ? 'NOT ' : ''}BETWEEN ${wrap(expr.low)} AND ${wrap(expr.high)}`;
    case 'in_list':
      return `${wrap(expr.operand)} ${expr.negated ? 'NOT ' : ''}IN (${expr.items.map(renderExpr).join(', ')})`;
    case 'like':
      return `${wrap(expr.operand)} ${expr.negated ? 'NOT ' : ''}LIKE ${wrap(expr.pattern)}`;
    case 'case': {
      const parts = ['CASE'];
      if (expr.operand !== null) {
        parts.push(renderExpr(expr.operand));
      }
      for (const branch of expr.whens) {
        parts.push(`WHEN ${renderExpr(branch.when)} THEN ${renderExpr(branch.then)}`);
      }
      if (expr.otherwise !== null) {
        parts.push(`ELSE ${renderExpr(expr.otherwise)}`);
      }
      parts.push('END');
      return parts.join(' ');
    }
    case 'call':
      return `${expr.name}(${expr.star ? '*' : `${expr.distinct ? 'DISTINCT ' : ''}${expr.args.map(renderExpr).join(', ')}`})`;
  }
}

function wrap(expr: Expr): string {
  const simple = expr.kind === 'literal' || expr.kind === 'column' || expr.kind === 'parameter' || expr.kind === 'call';
  return simple ? renderExpr(expr) : `(${renderExpr(expr)})`;
}
