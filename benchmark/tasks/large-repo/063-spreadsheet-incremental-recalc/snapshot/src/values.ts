/** The errors a formula can produce. They are values: they flow through formulas like numbers do. */
export type ErrorCode = '#DIV/0!' | '#VALUE!' | '#REF!' | '#NAME?' | '#N/A' | '#NUM!' | '#CYCLE!';

export const ERROR_CODES: readonly ErrorCode[] = ['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#N/A', '#NUM!', '#CYCLE!'];

export interface ErrorValue {
  readonly kind: 'error';
  readonly code: ErrorCode;
}

/** What a cell holds once evaluated. `null` is an empty cell. */
export type CellValue = number | string | boolean | null | ErrorValue;

const ERRORS = new Map<ErrorCode, ErrorValue>(ERROR_CODES.map((code) => [code, Object.freeze({ kind: 'error', code })]));

export function errorValue(code: ErrorCode): ErrorValue {
  const value = ERRORS.get(code);
  if (value === undefined) {
    throw new Error(`unknown error code ${code}`);
  }
  return value;
}

export function isError(value: unknown): value is ErrorValue {
  return typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'error';
}

export function isErrorCode(text: string): text is ErrorCode {
  return (ERROR_CODES as readonly string[]).includes(text);
}

/** A value as a number: empty is 0, a boolean 1 or 0, numeric text its number; other text is `#VALUE!`. */
export function toNumber(value: CellValue): number | ErrorValue {
  if (value === null) {
    return 0;
  }
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') {
      return 0;
    }
    const number = Number(trimmed);
    return Number.isFinite(number) ? number : errorValue('#VALUE!');
  }
  return value;
}

/** How a number reads in a cell with no format: up to 10 significant digits, no trailing zeros. */
export function formatGeneral(value: number): string {
  if (Number.isInteger(value) && Math.abs(value) < 1e15) {
    return String(value);
  }
  const text = Number(value.toPrecision(10)).toString();
  return text.includes('e') ? value.toExponential(5).replace(/\.?0+e/, 'e') : text;
}

export function toText(value: CellValue): string | ErrorValue {
  if (value === null) {
    return '';
  }
  if (typeof value === 'number') {
    return formatGeneral(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'TRUE' : 'FALSE';
  }
  return value;
}

export function toBoolean(value: CellValue): boolean | ErrorValue {
  if (value === null) {
    return false;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return value !== 0;
  }
  if (typeof value === 'string') {
    const upper = value.trim().toUpperCase();
    if (upper === 'TRUE' || upper === 'FALSE') {
      return upper === 'TRUE';
    }
    return errorValue('#VALUE!');
  }
  return value;
}

function rank(value: CellValue): number {
  if (value === null) {
    return 0;
  }
  if (typeof value === 'number') {
    return 1;
  }
  if (typeof value === 'string') {
    return 2;
  }
  if (typeof value === 'boolean') {
    return 3;
  }
  return 4;
}

/**
 * How two values sort: empty, then numbers, then text (ignoring case), then booleans, then errors. Used by
 * comparisons, sorting and lookups alike.
 */
export function compareValues(a: CellValue, b: CellValue): number {
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) {
    return byRank;
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return a === b ? 0 : a < b ? -1 : 1;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    const left = a.toLowerCase();
    const right = b.toLowerCase();
    return left === right ? 0 : left < right ? -1 : 1;
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    return a === b ? 0 : a ? 1 : -1;
  }
  if (isError(a) && isError(b)) {
    return ERROR_CODES.indexOf(a.code) - ERROR_CODES.indexOf(b.code);
  }
  return 0;
}

export function sameValue(a: CellValue, b: CellValue): boolean {
  if (isError(a) || isError(b)) {
    return isError(a) && isError(b) && a.code === b.code;
  }
  return a === b;
}

/** A value as the grid shows it. */
export function displayValue(value: CellValue): string {
  if (isError(value)) {
    return value.code;
  }
  const text = toText(value);
  return typeof text === 'string' ? text : text.code;
}
