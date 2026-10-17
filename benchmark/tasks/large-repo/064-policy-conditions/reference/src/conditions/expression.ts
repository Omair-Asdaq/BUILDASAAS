import type { AttributeValue } from '../attributes.js';
import { AuthzError } from '../errors.js';

/** What a condition computes with. */
export type Value = string | number | boolean | null | readonly Value[];

export const ROOTS = ['principal', 'resource', 'request'] as const;
export type Root = (typeof ROOTS)[number];

type CompareOp = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in';

type Node =
  | { readonly type: 'literal'; readonly value: Value }
  | { readonly type: 'list'; readonly items: readonly Node[] }
  | { readonly type: 'path'; readonly root: Root; readonly name: string }
  | { readonly type: 'call'; readonly name: string; readonly args: readonly Node[] }
  | { readonly type: 'not'; readonly operand: Node }
  | { readonly type: 'logic'; readonly op: '&&' | '||'; readonly left: Node; readonly right: Node }
  | { readonly type: 'compare'; readonly op: CompareOp; readonly left: Node; readonly right: Node };

/** A condition that parsed: its text, kept for documents and explanations, and its tree. */
export interface Condition {
  readonly text: string;
  readonly node: Node;
}

/** The attributes a condition can read, by root. */
export type ConditionEnv = Readonly<Record<Root, Readonly<Record<string, AttributeValue>>>>;

/** Evaluation went wrong (a function given a non-text, `!` given a non-boolean): the condition does not hold. */
class Failure extends Error {}

function text(value: Value): string {
  if (typeof value !== 'string') {
    throw new Failure('expected text');
  }
  return value;
}

const FUNCTIONS: Readonly<Record<string, { arity: number; call: (args: readonly Value[]) => Value }>> = {
  startsWith: { arity: 2, call: ([value, prefix]) => text(value ?? null).startsWith(text(prefix ?? null)) },
  endsWith: { arity: 2, call: ([value, suffix]) => text(value ?? null).endsWith(text(suffix ?? null)) },
  lower: { arity: 1, call: ([value]) => text(value ?? null).toLowerCase() },
};

type Token = { readonly kind: 'string' | 'number' | 'name' | 'op' | 'end'; readonly text: string; readonly at: number };

const OPERATORS = ['==', '!=', '<=', '>=', '&&', '||', '<', '>', '!', '(', ')', '[', ']', ',', '-'];

function refuse(source: string, message: string): never {
  throw new AuthzError('invalid_condition', `condition '${source}': ${message}`);
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index] as string;
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      let value = '';
      let cursor = index + 1;
      while (cursor < source.length && source[cursor] !== char) {
        if (source[cursor] === '\\' && cursor + 1 < source.length) {
          cursor += 1;
        }
        value += source[cursor];
        cursor += 1;
      }
      if (cursor >= source.length) {
        refuse(source, 'a text is not closed');
      }
      tokens.push({ kind: 'string', text: value, at: index });
      index = cursor + 1;
      continue;
    }
    const rest = source.slice(index);
    const number = /^\d+(\.\d+)?/.exec(rest);
    if (number !== null) {
      tokens.push({ kind: 'number', text: number[0], at: index });
      index += number[0].length;
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(rest);
    if (name !== null) {
      tokens.push({ kind: 'name', text: name[0], at: index });
      index += name[0].length;
      continue;
    }
    const op = OPERATORS.find((candidate) => rest.startsWith(candidate));
    if (op === undefined) {
      refuse(source, `unexpected '${char}' at ${index + 1}`);
    }
    tokens.push({ kind: 'op', text: op, at: index });
    index += op.length;
  }
  tokens.push({ kind: 'end', text: '', at: source.length });
  return tokens;
}

class Parser {
  private index = 0;

  constructor(
    private readonly source: string,
    private readonly tokens: readonly Token[],
  ) {}

  private peek(): Token {
    return this.tokens[this.index] as Token;
  }

  private take(): Token {
    const token = this.peek();
    this.index += 1;
    return token;
  }

  private expect(text: string): void {
    const token = this.take();
    if (token.kind !== 'op' || token.text !== text) {
      refuse(this.source, `expected '${text}' at ${token.at + 1}`);
    }
  }

  private isOp(text: string): boolean {
    const token = this.peek();
    return token.kind === 'op' && token.text === text;
  }

  parse(): Node {
    const node = this.or();
    if (this.peek().kind !== 'end') {
      refuse(this.source, `unexpected '${this.peek().text}' at ${this.peek().at + 1}`);
    }
    return node;
  }

  private or(): Node {
    let left = this.and();
    while (this.isOp('||')) {
      this.take();
      left = { type: 'logic', op: '||', left, right: this.and() };
    }
    return left;
  }

  private and(): Node {
    let left = this.comparison();
    while (this.isOp('&&')) {
      this.take();
      left = { type: 'logic', op: '&&', left, right: this.comparison() };
    }
    return left;
  }

  private comparison(): Node {
    const left = this.unary();
    const token = this.peek();
    const op = token.kind === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(token.text) ? token.text : token.kind === 'name' && token.text === 'in' ? 'in' : null;
    if (op === null) {
      return left;
    }
    this.take();
    return { type: 'compare', op: op as CompareOp, left, right: this.unary() };
  }

  private unary(): Node {
    if (this.isOp('!')) {
      this.take();
      return { type: 'not', operand: this.unary() };
    }
    return this.primary();
  }

  private primary(): Node {
    const token = this.take();
    switch (token.kind) {
      case 'string':
        return { type: 'literal', value: token.text };
      case 'number':
        return { type: 'literal', value: Number(token.text) };
      case 'op':
        if (token.text === '-' && this.peek().kind === 'number') {
          return { type: 'literal', value: -Number(this.take().text) };
        }
        if (token.text === '(') {
          const inner = this.or();
          this.expect(')');
          return inner;
        }
        if (token.text === '[') {
          const items: Node[] = [];
          if (!this.isOp(']')) {
            items.push(this.or());
            while (this.isOp(',')) {
              this.take();
              items.push(this.or());
            }
          }
          this.expect(']');
          return { type: 'list', items };
        }
        return refuse(this.source, `unexpected '${token.text}' at ${token.at + 1}`);
      case 'name':
        return this.name(token);
      default:
        return refuse(this.source, 'the condition ends too soon');
    }
  }

  private name(token: Token): Node {
    if (token.text === 'true' || token.text === 'false') {
      return { type: 'literal', value: token.text === 'true' };
    }
    if (token.text === 'null') {
      return { type: 'literal', value: null };
    }
    if (this.isOp('(')) {
      const fn = FUNCTIONS[token.text];
      if (fn === undefined || !Object.prototype.hasOwnProperty.call(FUNCTIONS, token.text)) {
        refuse(this.source, `unknown function ${token.text}`);
      }
      this.take();
      const args: Node[] = [];
      if (!this.isOp(')')) {
        args.push(this.or());
        while (this.isOp(',')) {
          this.take();
          args.push(this.or());
        }
      }
      this.expect(')');
      if (args.length !== fn.arity) {
        refuse(this.source, `${token.text} takes ${fn.arity} argument(s), not ${args.length}`);
      }
      return { type: 'call', name: token.text, args };
    }
    const parts = token.text.split('.');
    const root = parts[0] as Root;
    if (!(ROOTS as readonly string[]).includes(root)) {
      refuse(this.source, `'${token.text}' must start with principal., resource. or request.`);
    }
    if (parts.length !== 2) {
      refuse(this.source, `'${token.text}' must be ${root}.<name>`);
    }
    return { type: 'path', root, name: parts[1] as string };
  }
}

/** Parses and checks a condition; refuses one that does not (`invalid_condition`). */
export function compileCondition(source: string): Condition {
  if (typeof source !== 'string' || source.trim() === '') {
    throw new AuthzError('invalid_condition', 'a condition must be a non-empty expression');
  }
  return { text: source, node: new Parser(source, tokenize(source)).parse() };
}

function equal(a: Value, b: Value): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => equal(item, b[index] ?? null));
  }
  return typeof a === typeof b && a === b;
}

function ordered(op: CompareOp, a: Value, b: Value): boolean {
  if (!((typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string'))) {
    return false;
  }
  switch (op) {
    case '<':
      return a < b;
    case '<=':
      return a <= b;
    case '>':
      return a > b;
    default:
      return a >= b;
  }
}

function bool(value: Value): boolean {
  if (typeof value !== 'boolean') {
    throw new Failure('expected true or false');
  }
  return value;
}

function evaluate(node: Node, env: ConditionEnv): Value {
  switch (node.type) {
    case 'literal':
      return node.value;
    case 'list':
      return node.items.map((item) => evaluate(item, env));
    case 'path':
      return (env[node.root][node.name] as Value | undefined) ?? null;
    case 'call':
      return (FUNCTIONS[node.name] as { call: (args: readonly Value[]) => Value }).call(node.args.map((arg) => evaluate(arg, env)));
    case 'not':
      return !bool(evaluate(node.operand, env));
    case 'logic': {
      const left = bool(evaluate(node.left, env));
      if (node.op === '&&' ? !left : left) {
        return left;
      }
      return bool(evaluate(node.right, env));
    }
    case 'compare': {
      const left = evaluate(node.left, env);
      const right = evaluate(node.right, env);
      switch (node.op) {
        case '==':
          return equal(left, right);
        case '!=':
          return !equal(left, right);
        case 'in':
          if (Array.isArray(right)) {
            return right.some((item) => equal(left, item));
          }
          return typeof left === 'string' && typeof right === 'string' && right.includes(left);
        default:
          return ordered(node.op, left, right);
      }
    }
  }
}

/** Whether a condition holds: only `true` counts, and a failure does not hold. */
export function holds(condition: Condition, env: ConditionEnv): boolean {
  try {
    return evaluate(condition.node, env) === true;
  } catch (error) {
    if (error instanceof Failure) {
      return false;
    }
    throw error;
  }
}
