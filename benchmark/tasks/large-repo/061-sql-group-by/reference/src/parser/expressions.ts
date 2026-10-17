import { real } from '../values.js';
import type { BinaryOp, Expr } from './ast.js';
import type { TokenCursor } from './cursor.js';

/**
 * Expressions by precedence, loosest first: OR, AND, NOT, comparison (`=`, `<>`, `<`, …, `IS NULL`,
 * `BETWEEN`, `IN`, `LIKE`), `||`, `+ -`, `* / %`, unary `- +`, then primaries.
 */
export function parseExpression(c: TokenCursor): Expr {
  return parseOr(c);
}

function binary(op: BinaryOp, left: Expr, right: Expr): Expr {
  return { kind: 'binary', op, left, right, span: { start: left.span.start, end: right.span.end } };
}

function parseOr(c: TokenCursor): Expr {
  let left = parseAnd(c);
  while (c.acceptKeyword('OR')) {
    left = binary('OR', left, parseAnd(c));
  }
  return left;
}

function parseAnd(c: TokenCursor): Expr {
  let left = parseNot(c);
  while (c.acceptKeyword('AND')) {
    left = binary('AND', left, parseNot(c));
  }
  return left;
}

function parseNot(c: TokenCursor): Expr {
  if (c.atKeyword('NOT')) {
    const start = c.next().start;
    const operand = parseNot(c);
    return { kind: 'unary', op: 'NOT', operand, span: { start, end: operand.span.end } };
  }
  return parseComparison(c);
}

const COMPARISONS: readonly string[] = ['=', '<>', '!=', '<', '<=', '>', '>='];

function parseComparison(c: TokenCursor): Expr {
  let left = parseConcat(c);
  for (;;) {
    if (c.atOperator(...COMPARISONS)) {
      const token = c.next();
      const op = (token.value === '!=' ? '<>' : token.value) as BinaryOp;
      left = binary(op, left, parseConcat(c));
      continue;
    }
    if (c.atKeyword('IS')) {
      c.next();
      const negated = c.acceptKeyword('NOT');
      c.expectKeyword('NULL');
      left = { kind: 'is_null', operand: left, negated, span: { start: left.span.start, end: c.lastEnd } };
      continue;
    }
    const negated = c.atKeyword('NOT') && (c.peek(1).value === 'BETWEEN' || c.peek(1).value === 'IN' || c.peek(1).value === 'LIKE');
    if (negated) {
      c.next();
    }
    if (c.acceptKeyword('BETWEEN')) {
      const low = parseConcat(c);
      c.expectKeyword('AND');
      const high = parseConcat(c);
      left = { kind: 'between', operand: left, low, high, negated, span: { start: left.span.start, end: high.span.end } };
      continue;
    }
    if (c.acceptKeyword('IN')) {
      c.expectPunctuation('(');
      const items: Expr[] = [parseExpression(c)];
      while (c.acceptPunctuation(',')) {
        items.push(parseExpression(c));
      }
      c.expectPunctuation(')');
      left = { kind: 'in_list', operand: left, items, negated, span: { start: left.span.start, end: c.lastEnd } };
      continue;
    }
    if (c.acceptKeyword('LIKE')) {
      const pattern = parseConcat(c);
      left = { kind: 'like', operand: left, pattern, negated, span: { start: left.span.start, end: pattern.span.end } };
      continue;
    }
    if (negated) {
      throw c.error('expected BETWEEN, IN or LIKE after NOT');
    }
    return left;
  }
}

function parseConcat(c: TokenCursor): Expr {
  let left = parseAdditive(c);
  while (c.atOperator('||')) {
    c.next();
    left = binary('||', left, parseAdditive(c));
  }
  return left;
}

function parseAdditive(c: TokenCursor): Expr {
  let left = parseMultiplicative(c);
  while (c.atOperator('+', '-')) {
    const op = c.next().value as BinaryOp;
    left = binary(op, left, parseMultiplicative(c));
  }
  return left;
}

function parseMultiplicative(c: TokenCursor): Expr {
  let left = parseUnary(c);
  while (c.atOperator('*', '/', '%')) {
    const op = c.next().value as BinaryOp;
    left = binary(op, left, parseUnary(c));
  }
  return left;
}

function parseUnary(c: TokenCursor): Expr {
  if (c.atOperator('-', '+')) {
    const token = c.next();
    const operand = parseUnary(c);
    return { kind: 'unary', op: token.value === '-' ? 'NEG' : 'POS', operand, span: { start: token.start, end: operand.span.end } };
  }
  return parsePrimary(c);
}

function parseCase(c: TokenCursor, start: number): Expr {
  const operand = c.atKeyword('WHEN') ? null : parseExpression(c);
  const whens: { when: Expr; then: Expr }[] = [];
  while (c.acceptKeyword('WHEN')) {
    const when = parseExpression(c);
    c.expectKeyword('THEN');
    whens.push({ when, then: parseExpression(c) });
  }
  if (whens.length === 0) {
    throw c.error('expected WHEN');
  }
  const otherwise = c.acceptKeyword('ELSE') ? parseExpression(c) : null;
  c.expectKeyword('END');
  return { kind: 'case', operand, whens, otherwise, span: { start, end: c.lastEnd } };
}

/**
 * A function call's arguments, after its name: `()`, `(*)`, or expressions separated by commas, optionally
 * after DISTINCT. Which functions accept `*` and DISTINCT is the planner's to check.
 */
function parseArguments(c: TokenCursor): { args: Expr[]; distinct: boolean; star: boolean } {
  c.expectPunctuation('(');
  if (c.atOperator('*')) {
    c.next();
    c.expectPunctuation(')');
    return { args: [], distinct: false, star: true };
  }
  const distinct = c.acceptKeyword('DISTINCT');
  const args: Expr[] = [];
  if (!c.atPunctuation(')')) {
    args.push(parseExpression(c));
    while (c.acceptPunctuation(',')) {
      args.push(parseExpression(c));
    }
  }
  c.expectPunctuation(')');
  return { args, distinct, star: false };
}

function parsePrimary(c: TokenCursor): Expr {
  const token = c.peek();
  const span = { start: token.start, end: token.end };
  switch (token.kind) {
    case 'integer':
      c.next();
      return { kind: 'literal', value: Number(token.value), span };
    case 'real':
      c.next();
      return { kind: 'literal', value: real(Number(token.value)), span };
    case 'string':
      c.next();
      return { kind: 'literal', value: token.value, span };
    case 'parameter':
      c.next();
      return { kind: 'parameter', index: c.parameters++, span };
    case 'keyword':
      if (token.value === 'NULL' || token.value === 'TRUE' || token.value === 'FALSE') {
        c.next();
        return { kind: 'literal', value: token.value === 'NULL' ? null : token.value === 'TRUE', span };
      }
      if (token.value === 'CASE') {
        c.next();
        return parseCase(c, token.start);
      }
      throw c.error('expected an expression');
    case 'punctuation':
      if (token.value === '(') {
        c.next();
        const inner = parseExpression(c);
        c.expectPunctuation(')');
        return inner;
      }
      throw c.error('expected an expression');
    case 'identifier':
    case 'quoted_identifier': {
      c.next();
      if (token.kind === 'identifier' && c.atPunctuation('(')) {
        const { args, distinct, star } = parseArguments(c);
        return { kind: 'call', name: token.value.toUpperCase(), args, distinct, star, span: { start: token.start, end: c.lastEnd } };
      }
      if (c.atPunctuation('.') && c.peek(1).kind !== 'operator') {
        c.next();
        const name = c.expectIdentifier('a column name');
        return { kind: 'column', table: token.value, name, span: { start: token.start, end: c.lastEnd } };
      }
      return { kind: 'column', table: null, name: token.value, span };
    }
    default:
      throw c.error('expected an expression');
  }
}
