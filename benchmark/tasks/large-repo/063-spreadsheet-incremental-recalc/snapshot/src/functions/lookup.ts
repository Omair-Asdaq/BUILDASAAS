import { compareValues, errorValue, isError, sameValue } from '../values.js';
import type { CellValue } from '../values.js';
import { define, isRangeArg, numberArg, scalar } from './registry.js';
import type { Arg, SpreadsheetFunction } from './registry.js';

function rowsOf(arg: Arg | undefined): readonly (readonly CellValue[])[] {
  if (arg === undefined) {
    return [];
  }
  return isRangeArg(arg) ? arg.rows : [[arg]];
}

/** Where `value` is in `values`: exact (0), or the last position not above it in an ascending list (1). */
export function position(value: CellValue, values: readonly CellValue[], mode: 0 | 1): number | null {
  if (mode === 0) {
    const index = values.findIndex((candidate) => sameValue(candidate, value) || (typeof candidate === 'string' && typeof value === 'string' && candidate.toLowerCase() === value.toLowerCase()));
    return index === -1 ? null : index;
  }
  let found: number | null = null;
  for (let index = 0; index < values.length; index += 1) {
    const candidate = values[index] ?? null;
    if (candidate === null) {
      continue;
    }
    if (compareValues(candidate, value) > 0) {
      break;
    }
    found = index;
  }
  return found;
}

function lookup(name: string, vertical: boolean): SpreadsheetFunction {
  return define({
    name,
    minArgs: 3,
    maxArgs: 4,
    call: ([valueArg, tableArg, indexArg, approximateArg]) => {
      const value = scalar(valueArg ?? null);
      const index = numberArg(indexArg ?? null);
      if (isError(value)) {
        return value;
      }
      if (isError(index)) {
        return index;
      }
      const approximate = approximateArg === undefined ? true : scalar(approximateArg) === true || scalar(approximateArg) === 1;
      const rows = rowsOf(tableArg);
      const keys = vertical ? rows.map((row) => row[0] ?? null) : [...(rows[0] ?? [])];
      const width = vertical ? (rows[0]?.length ?? 0) : rows.length;
      if (index < 1 || index > width) {
        return errorValue('#REF!');
      }
      const at = position(value, keys, approximate ? 1 : 0);
      if (at === null) {
        return errorValue('#N/A');
      }
      return (vertical ? rows[at]?.[index - 1] : rows[index - 1]?.[at]) ?? null;
    },
  });
}

export const LOOKUP_FUNCTIONS: readonly SpreadsheetFunction[] = [
  lookup('VLOOKUP', true),
  lookup('HLOOKUP', false),
  define({
    name: 'INDEX',
    minArgs: 2,
    maxArgs: 3,
    call: ([tableArg, rowArg, colArg]) => {
      const rows = rowsOf(tableArg);
      const row = numberArg(rowArg ?? null);
      const col = colArg === undefined ? 1 : numberArg(colArg);
      if (isError(row)) {
        return row;
      }
      if (isError(col)) {
        return col;
      }
      // A one-row range is indexed along the row.
      if (rows.length === 1 && colArg === undefined) {
        return rows[0]?.[row - 1] ?? errorValue('#REF!');
      }
      return rows[row - 1]?.[col - 1] ?? (row >= 1 && row <= rows.length && col >= 1 && col <= (rows[0]?.length ?? 0) ? null : errorValue('#REF!'));
    },
  }),
  define({
    name: 'MATCH',
    minArgs: 2,
    maxArgs: 3,
    call: ([valueArg, rangeArg, typeArg]) => {
      const value = scalar(valueArg ?? null);
      if (isError(value)) {
        return value;
      }
      const rows = rowsOf(rangeArg);
      const values = rows.length === 1 ? [...(rows[0] ?? [])] : rows.map((row) => row[0] ?? null);
      const type = typeArg === undefined ? 1 : numberArg(typeArg);
      if (isError(type)) {
        return type;
      }
      const at = position(value, values, type === 0 ? 0 : 1);
      return at === null ? errorValue('#N/A') : at + 1;
    },
  }),
  define({
    name: 'CHOOSE',
    minArgs: 2,
    maxArgs: 255,
    call: ([indexArg, ...choices]) => {
      const index = numberArg(indexArg ?? null);
      if (isError(index)) {
        return index;
      }
      const choice = choices[Math.trunc(index) - 1];
      return choice === undefined ? errorValue('#VALUE!') : scalar(choice);
    },
  }),
];
