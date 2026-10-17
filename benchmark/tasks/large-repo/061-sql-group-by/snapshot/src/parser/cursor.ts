import { SqlError } from '../errors.js';
import type { Token } from '../lexer/tokens.js';
import type { Span } from './ast.js';

/** A position in the token list, with the small vocabulary every parsing function uses. */
export class TokenCursor {
  private index = 0;
  /** How many `?` have been read so far: the next one's index. */
  parameters = 0;

  constructor(
    readonly text: string,
    private readonly tokens: readonly Token[],
  ) {}

  peek(offset = 0): Token {
    return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)] as Token;
  }

  next(): Token {
    const token = this.peek();
    if (token.kind !== 'eof') {
      this.index += 1;
    }
    return token;
  }

  /** The end of the last token read. */
  get lastEnd(): number {
    return this.index === 0 ? 0 : (this.tokens[this.index - 1] as Token).end;
  }

  atKeyword(...words: string[]): boolean {
    const token = this.peek();
    return token.kind === 'keyword' && words.includes(token.value);
  }

  acceptKeyword(word: string): boolean {
    if (this.atKeyword(word)) {
      this.next();
      return true;
    }
    return false;
  }

  expectKeyword(word: string): Token {
    if (!this.atKeyword(word)) {
      throw this.error(`expected ${word}`);
    }
    return this.next();
  }

  atPunctuation(value: string): boolean {
    const token = this.peek();
    return token.kind === 'punctuation' && token.value === value;
  }

  acceptPunctuation(value: string): boolean {
    if (this.atPunctuation(value)) {
      this.next();
      return true;
    }
    return false;
  }

  expectPunctuation(value: string): Token {
    if (!this.atPunctuation(value)) {
      throw this.error(`expected '${value}'`);
    }
    return this.next();
  }

  atOperator(...values: string[]): boolean {
    const token = this.peek();
    return token.kind === 'operator' && values.includes(token.value);
  }

  /** An identifier, quoted or not; a keyword is refused with what was expected. */
  expectIdentifier(what: string): string {
    const token = this.peek();
    if (token.kind === 'identifier' || token.kind === 'quoted_identifier') {
      this.next();
      return token.value;
    }
    throw this.error(`expected ${what}`);
  }

  atIdentifier(): boolean {
    const kind = this.peek().kind;
    return kind === 'identifier' || kind === 'quoted_identifier';
  }

  atEnd(): boolean {
    return this.peek().kind === 'eof';
  }

  slice(span: Span): string {
    return this.text.slice(span.start, span.end);
  }

  error(message: string, token: Token = this.peek()): SqlError {
    const found = token.kind === 'eof' ? 'the end of the statement' : `'${this.text.slice(token.start, token.end)}'`;
    return new SqlError('syntax_error', `${message}, found ${found}`, token.start);
  }
}
