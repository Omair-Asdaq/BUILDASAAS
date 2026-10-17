export type TokenKind =
  | 'keyword'
  | 'identifier'
  | 'quoted_identifier'
  | 'integer'
  | 'real'
  | 'string'
  | 'operator'
  | 'punctuation'
  | 'parameter'
  | 'eof';

export interface Token {
  readonly kind: TokenKind;
  /** Keywords upper-cased; identifiers lower-cased unless quoted; strings without their quotes. */
  readonly value: string;
  /** Where the token starts and ends in the statement text. */
  readonly start: number;
  readonly end: number;
}

export const KEYWORDS: ReadonlySet<string> = new Set([
  'SELECT',
  'DISTINCT',
  'FROM',
  'WHERE',
  'GROUP',
  'BY',
  'HAVING',
  'ORDER',
  'ASC',
  'DESC',
  'LIMIT',
  'OFFSET',
  'AS',
  'JOIN',
  'LEFT',
  'INNER',
  'OUTER',
  'ON',
  'AND',
  'OR',
  'NOT',
  'IS',
  'NULL',
  'TRUE',
  'FALSE',
  'IN',
  'BETWEEN',
  'LIKE',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'INSERT',
  'INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'CREATE',
  'TABLE',
  'DROP',
  'IF',
  'EXISTS',
  'PRIMARY',
  'KEY',
  'DEFAULT',
  'EXPLAIN',
]);

export const OPERATORS: readonly string[] = ['<>', '!=', '<=', '>=', '||', '=', '<', '>', '+', '-', '*', '/', '%'];

export const PUNCTUATION: readonly string[] = ['(', ')', ',', '.', ';'];
