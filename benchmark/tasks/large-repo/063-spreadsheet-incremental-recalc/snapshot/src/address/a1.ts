import { SheetError } from '../errors.js';

export const MAX_ROWS = 1_048_576;
export const MAX_COLUMNS = 16_384;

/** A reference to one cell; rows and columns count from 0. `sheet` is `null` for the formula's own sheet. */
export interface CellRef {
  readonly sheet: string | null;
  readonly row: number;
  readonly col: number;
  readonly absRow: boolean;
  readonly absCol: boolean;
}

/** `0` → `A`, `25` → `Z`, `26` → `AA`. */
export function columnName(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_COLUMNS) {
    throw new SheetError('invalid_address', `column ${index} is out of range`);
  }
  let name = '';
  let rest = index + 1;
  while (rest > 0) {
    const digit = (rest - 1) % 26;
    name = String.fromCharCode(65 + digit) + name;
    rest = Math.floor((rest - 1) / 26);
  }
  return name;
}

/** `A` → `0`, `AA` → `26`; any case. */
export function columnIndex(name: string): number {
  if (!/^[A-Za-z]{1,3}$/.test(name)) {
    throw new SheetError('invalid_address', `'${name}' is not a column`);
  }
  let index = 0;
  for (const char of name.toUpperCase()) {
    index = index * 26 + (char.charCodeAt(0) - 64);
  }
  if (index > MAX_COLUMNS) {
    throw new SheetError('invalid_address', `column ${name} is out of range`);
  }
  return index - 1;
}

/** `(0, 0)` → `A1`. */
export function formatAddress(row: number, col: number): string {
  if (!Number.isInteger(row) || row < 0 || row >= MAX_ROWS) {
    throw new SheetError('invalid_address', `row ${row + 1} is out of range`);
  }
  return `${columnName(col)}${row + 1}`;
}

const SIMPLE_SHEET = /^[A-Za-z_][A-Za-z0-9_.]*$/;

/** A sheet name as a reference writes it: quoted when it has anything but letters, digits, `_` and `.`. */
export function quoteSheet(name: string): string {
  return SIMPLE_SHEET.test(name) && !/^[A-Za-z]{1,3}[0-9]+$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`;
}

/** Splits `Sheet1!A1` or `'My sheet'!A1:B2` into the sheet (or `null`) and the rest. */
export function splitSheet(text: string): { sheet: string | null; rest: string } {
  if (text.startsWith("'")) {
    let index = 1;
    let name = '';
    while (index < text.length) {
      const char = text[index];
      if (char === "'") {
        if (text[index + 1] === "'") {
          name += "'";
          index += 2;
          continue;
        }
        break;
      }
      name += char;
      index += 1;
    }
    if (text[index] !== "'" || text[index + 1] !== '!') {
      throw new SheetError('invalid_address', `'${text}' has an unterminated sheet name`);
    }
    return { sheet: name, rest: text.slice(index + 2) };
  }
  const bang = text.lastIndexOf('!');
  return bang === -1 ? { sheet: null, rest: text } : { sheet: text.slice(0, bang), rest: text.slice(bang + 1) };
}

const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)$/;

/** Parses `A1`, `$B$2` or `Sheet2!C3`. */
export function parseCellRef(text: string): CellRef {
  const { sheet, rest } = splitSheet(text.trim());
  const match = CELL.exec(rest);
  if (match === null) {
    throw new SheetError('invalid_address', `'${text}' is not a cell address`);
  }
  const row = Number(match[4]) - 1;
  if (row < 0 || row >= MAX_ROWS) {
    throw new SheetError('invalid_address', `'${text}' is out of range`);
  }
  return { sheet, row, col: columnIndex(match[2] ?? ''), absRow: match[3] === '$', absCol: match[1] === '$' };
}

export function isCellRef(text: string): boolean {
  try {
    parseCellRef(text);
    return true;
  } catch {
    return false;
  }
}

/** A reference as a formula writes it, with its `$` marks and, when it has one, its sheet. */
export function formatCellRef(ref: CellRef): string {
  const body = `${ref.absCol ? '$' : ''}${columnName(ref.col)}${ref.absRow ? '$' : ''}${ref.row + 1}`;
  return ref.sheet === null ? body : `${quoteSheet(ref.sheet)}!${body}`;
}
