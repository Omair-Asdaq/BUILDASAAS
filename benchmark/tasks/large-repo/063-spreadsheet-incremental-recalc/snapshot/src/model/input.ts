import { parseFormula } from '../formula/parser.js';
import type { Node } from '../formula/ast.js';
import type { CellValue } from '../values.js';

export type Input = string | number | boolean | null;

export type ParsedInput =
  | { readonly kind: 'empty' }
  | { readonly kind: 'value'; readonly value: CellValue; readonly text: string }
  | { readonly kind: 'formula'; readonly formula: Node; readonly text: string };

const NUMBER = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

/**
 * What typing `input` into a cell means: nothing, a value, or a formula. A formula that does not parse is
 * refused (`parse_error`); the cell keeps what it had.
 */
export function parseInput(input: Input): ParsedInput {
  if (input === null || input === '') {
    return { kind: 'empty' };
  }
  if (typeof input === 'number') {
    return { kind: 'value', value: input, text: String(input) };
  }
  if (typeof input === 'boolean') {
    return { kind: 'value', value: input, text: input ? 'TRUE' : 'FALSE' };
  }
  if (input.startsWith('=') && input.length > 1) {
    return { kind: 'formula', formula: parseFormula(input.slice(1)), text: input };
  }
  if (input.startsWith("'")) {
    return { kind: 'value', value: input.slice(1), text: input };
  }
  const trimmed = input.trim();
  const upper = trimmed.toUpperCase();
  if (upper === 'TRUE' || upper === 'FALSE') {
    return { kind: 'value', value: upper === 'TRUE', text: upper };
  }
  if (NUMBER.test(trimmed)) {
    return { kind: 'value', value: Number(trimmed), text: input };
  }
  if (trimmed.endsWith('%') && NUMBER.test(trimmed.slice(0, -1))) {
    return { kind: 'value', value: Number(trimmed.slice(0, -1)) / 100, text: input };
  }
  return { kind: 'value', value: input, text: input };
}
