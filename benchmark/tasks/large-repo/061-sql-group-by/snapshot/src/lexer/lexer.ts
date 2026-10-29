import { SqlError } from '../errors.js';
import { KEYWORDS, OPERATORS, PUNCTUATION } from './tokens.js';
import type { Token } from './tokens.js';

function isIdentifierStart(char: string): boolean {
  return /[A-Za-z_]/.test(char);
}

function isIdentifierPart(char: string): boolean {
  return /[A-Za-z0-9_]/.test(char);
}

/**
 * Splits a statement into tokens. Comments (`-- …` to the end of the line, `/* … *\/`) and whitespace are
 * skipped. Strings use single quotes, a doubled quote standing for one; identifiers may be double-quoted to
 * keep their case.
 */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  const push = (kind: Token['kind'], value: string, start: number): void => {
    tokens.push({ kind, value, start, end: index });
  };
  while (index < text.length) {
    const char = text[index] as string;
    const start = index;
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (char === '-' && text[index + 1] === '-') {
      while (index < text.length && text[index] !== '\n') {
        index += 1;
      }
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2);
      if (close === -1) {
        throw new SqlError('syntax_error', 'unterminated comment', start);
      }
      index = close + 2;
      continue;
    }
    if (char === "'") {
      let value = '';
      index += 1;
      for (;;) {
        if (index >= text.length) {
          throw new SqlError('syntax_error', 'unterminated string', start);
        }
        const next = text[index] as string;
        if (next === "'") {
          if (text[index + 1] === "'") {
            value += "'";
            index += 2;
            continue;
          }
          index += 1;
          break;
        }
        value += next;
        index += 1;
      }
      push('string', value, start);
      continue;
    }
    if (char === '"') {
      const close = text.indexOf('"', index + 1);
      if (close === -1) {
        throw new SqlError('syntax_error', 'unterminated quoted identifier', start);
      }
      const name = text.slice(index + 1, close);
      if (name === '') {
        throw new SqlError('syntax_error', 'an identifier cannot be empty', start);
      }
      index = close + 1;
      push('quoted_identifier', name, start);
      continue;
    }
    if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(text[index + 1] ?? ''))) {
      while (/[0-9]/.test(text[index] ?? '')) {
        index += 1;
      }
      let isReal = false;
      if (text[index] === '.' && /[0-9]/.test(text[index + 1] ?? '')) {
        isReal = true;
        index += 1;
        while (/[0-9]/.test(text[index] ?? '')) {
          index += 1;
        }
      } else if (text[index] === '.' && !isIdentifierStart(text[index + 1] ?? '')) {
        isReal = true;
        index += 1;
      }
      if (/[eE]/.test(text[index] ?? '') && /[-+0-9]/.test(text[index + 1] ?? '')) {
        isReal = true;
        index += 2;
        while (/[0-9]/.test(text[index] ?? '')) {
          index += 1;
        }
      }
      push(isReal ? 'real' : 'integer', text.slice(start, index), start);
      continue;
    }
    if (isIdentifierStart(char)) {
      while (index < text.length && isIdentifierPart(text[index] as string)) {
        index += 1;
      }
      const word = text.slice(start, index);
      const upper = word.toUpperCase();
      if (KEYWORDS.has(upper)) {
        push('keyword', upper, start);
      } else {
        push('identifier', word.toLowerCase(), start);
      }
      continue;
    }
    if (char === '?') {
      index += 1;
      push('parameter', '?', start);
      continue;
    }
    const operator = OPERATORS.find((candidate) => text.startsWith(candidate, index));
    if (operator !== undefined) {
      index += operator.length;
      push('operator', operator, start);
      continue;
    }
    if (PUNCTUATION.includes(char)) {
      index += 1;
      push('punctuation', char, start);
      continue;
    }
    throw new SqlError('syntax_error', `unexpected character '${char}'`, start);
  }
  tokens.push({ kind: 'eof', value: '', start: text.length, end: text.length });
  return tokens;
}
