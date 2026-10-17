import { parseCellRef } from '../address/a1.js';
import { parseRangeRef } from '../address/range.js';
import { SheetError } from '../errors.js';
import { PERCENT_PRECEDENCE, PRECEDENCE, UNARY_PRECEDENCE, isBinaryOperator } from './ast.js';
import type { Node } from './ast.js';
import { tokenize } from './tokens.js';
import type { Token } from './tokens.js';

class Parser {
  private index = 0;

  constructor(
    private readonly text: string,
    private readonly tokens: Token[],
  ) {}

  private peek(): Token {
    return this.tokens[this.index] ?? { kind: 'end', at: this.text.length };
  }

  private take(): Token {
    const token = this.peek();
    this.index += 1;
    return token;
  }

  private fail(token: Token, message: string): never {
    throw new SheetError('parse_error', `${message} at ${token.at + 1} in '${this.text}'`);
  }

  parse(): Node {
    const node = this.expression(0);
    const next = this.peek();
    if (next.kind !== 'end') {
      this.fail(next, 'unexpected input');
    }
    return node;
  }

  private expression(minimum: number): Node {
    let left = this.prefix();
    for (;;) {
      const token = this.peek();
      if (token.kind !== 'op') {
        return left;
      }
      if (token.text === '%') {
        if (PERCENT_PRECEDENCE < minimum) {
          return left;
        }
        this.take();
        left = { type: 'percent', operand: left };
        continue;
      }
      if (!isBinaryOperator(token.text)) {
        this.fail(token, `'${token.text}' cannot join two values`);
      }
      const precedence = PRECEDENCE[token.text];
      if (precedence < minimum) {
        return left;
      }
      this.take();
      // Every binary operator groups to the left, `^` included: 2^3^2 is (2^3)^2.
      const right = this.expression(precedence + 1);
      left = { type: 'binary', op: token.text, left, right };
    }
  }

  private prefix(): Node {
    const token = this.take();
    switch (token.kind) {
      case 'number':
        return { type: 'number', value: token.value };
      case 'string':
        return { type: 'string', value: token.value };
      case 'boolean':
        return { type: 'boolean', value: token.value };
      case 'error':
        return { type: 'error', code: token.code };
      case 'ref':
        return token.text.includes(':') ? { type: 'range', ref: parseRangeRef(token.text) } : { type: 'cell', ref: parseCellRef(token.text) };
      case 'name':
        if (this.peek().kind === '(') {
          return this.call(token.text.toUpperCase());
        }
        return { type: 'name', name: token.text };
      case '(': {
        const inner = this.expression(0);
        const close = this.take();
        if (close.kind !== ')') {
          this.fail(close, 'expected )');
        }
        return inner;
      }
      case 'op':
        if (token.text === '-' || token.text === '+') {
          return { type: 'unary', op: token.text, operand: this.expression(UNARY_PRECEDENCE) };
        }
        return this.fail(token, `'${token.text}' cannot start a value`);
      default:
        return this.fail(token, 'expected a value');
    }
  }

  private call(name: string): Node {
    this.take();
    const args: Node[] = [];
    if (this.peek().kind === ')') {
      this.take();
      return { type: 'call', name, args };
    }
    for (;;) {
      args.push(this.expression(0));
      const next = this.take();
      if (next.kind === ')') {
        return { type: 'call', name, args };
      }
      if (next.kind !== ',') {
        this.fail(next, `expected , or ) in ${name}()`);
      }
    }
  }
}

/** Parses a formula's text, without its leading `=`. */
export function parseFormula(text: string): Node {
  return new Parser(text, tokenize(text)).parse();
}
