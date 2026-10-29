import { SheetError } from '../errors.js';
import { isErrorCode } from '../values.js';
import type { ErrorCode } from '../values.js';

export type Token =
  | { readonly kind: 'number'; readonly value: number; readonly at: number }
  | { readonly kind: 'string'; readonly value: string; readonly at: number }
  | { readonly kind: 'boolean'; readonly value: boolean; readonly at: number }
  | { readonly kind: 'error'; readonly code: ErrorCode; readonly at: number }
  /** A cell or range, with its sheet when it has one: `A1`, `$B$2:C3`, `'Q1 sales'!A1`. */
  | { readonly kind: 'ref'; readonly text: string; readonly at: number }
  /** A function name (when `(` follows) or a named range. */
  | { readonly kind: 'name'; readonly text: string; readonly at: number }
  | { readonly kind: 'op'; readonly text: string; readonly at: number }
  | { readonly kind: '('; readonly at: number }
  | { readonly kind: ')'; readonly at: number }
  | { readonly kind: ','; readonly at: number }
  | { readonly kind: 'end'; readonly at: number };

const NUMBER = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/;
const WORD = /^[A-Za-z_$][A-Za-z0-9_.$]*/;
const CELL_PART = /^\$?[A-Za-z]{1,3}\$?[0-9]+/;
const CELL_WORD = /^\$?[A-Za-z]{1,3}\$?[0-9]+$/;
const OPERATORS = ['<>', '<=', '>=', '+', '-', '*', '/', '^', '&', '=', '<', '>', '%'];

function fail(text: string, at: number, message: string): never {
  throw new SheetError('parse_error', `${message} at ${at + 1} in '${text}'`);
}

/** The cell part after a sheet prefix, and a second one after `:`. */
function readCells(text: string, from: number): number {
  const first = CELL_PART.exec(text.slice(from));
  if (first === null) {
    fail(text, from, 'a cell reference must follow the sheet name');
  }
  let end = from + first[0].length;
  if (text[end] === ':') {
    const second = CELL_PART.exec(text.slice(end + 1));
    if (second === null) {
      fail(text, end, 'a range needs a cell after the colon');
    }
    end += 1 + second[0].length;
  }
  return end;
}

/** Splits a formula (without its `=`) into tokens. */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? '';
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    const rest = text.slice(index);
    const number = NUMBER.exec(rest);
    if (number !== null) {
      tokens.push({ kind: 'number', value: Number(number[0]), at: index });
      index += number[0].length;
      continue;
    }
    if (char === '"') {
      let value = '';
      let cursor = index + 1;
      for (;;) {
        if (cursor >= text.length) {
          fail(text, index, 'unterminated text');
        }
        if (text[cursor] === '"') {
          if (text[cursor + 1] === '"') {
            value += '"';
            cursor += 2;
            continue;
          }
          break;
        }
        value += text[cursor];
        cursor += 1;
      }
      tokens.push({ kind: 'string', value, at: index });
      index = cursor + 1;
      continue;
    }
    if (char === '#') {
      const code = ['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#N/A', '#NUM!', '#CYCLE!'].find((candidate) => rest.toUpperCase().startsWith(candidate));
      if (code === undefined || !isErrorCode(code)) {
        fail(text, index, 'unknown error literal');
      }
      tokens.push({ kind: 'error', code, at: index });
      index += code.length;
      continue;
    }
    if (char === "'") {
      let cursor = index + 1;
      while (cursor < text.length && !(text[cursor] === "'" && text[cursor + 1] !== "'")) {
        cursor += text[cursor] === "'" ? 2 : 1;
      }
      if (text[cursor] !== "'" || text[cursor + 1] !== '!') {
        fail(text, index, 'a quoted sheet name must be followed by !');
      }
      const end = readCells(text, cursor + 2);
      tokens.push({ kind: 'ref', text: text.slice(index, end), at: index });
      index = end;
      continue;
    }
    const word = WORD.exec(rest);
    if (word !== null) {
      const after = index + word[0].length;
      if (text[after] === '!') {
        const end = readCells(text, after + 1);
        tokens.push({ kind: 'ref', text: text.slice(index, end), at: index });
        index = end;
        continue;
      }
      if (CELL_WORD.test(word[0]) && text[after] !== '(') {
        const end = readCells(text, index);
        tokens.push({ kind: 'ref', text: text.slice(index, end), at: index });
        index = end;
        continue;
      }
      const upper = word[0].toUpperCase();
      if ((upper === 'TRUE' || upper === 'FALSE') && text[after] !== '(') {
        tokens.push({ kind: 'boolean', value: upper === 'TRUE', at: index });
      } else {
        tokens.push({ kind: 'name', text: word[0], at: index });
      }
      index = after;
      continue;
    }
    if (char === '(' || char === ')' || char === ',') {
      tokens.push({ kind: char, at: index });
      index += 1;
      continue;
    }
    const op = OPERATORS.find((candidate) => rest.startsWith(candidate));
    if (op === undefined) {
      fail(text, index, `unexpected '${char}'`);
    }
    tokens.push({ kind: 'op', text: op, at: index });
    index += op.length;
  }
  tokens.push({ kind: 'end', at: text.length });
  return tokens;
}
