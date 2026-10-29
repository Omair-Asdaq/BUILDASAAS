import { compareValues, isError, toNumber } from '../values.js';
import type { CellValue } from '../values.js';
import { define, isRangeArg, scalar } from './registry.js';
import type { Arg, SpreadsheetFunction } from './registry.js';

export type Criterion = (value: CellValue) => boolean;

function wildcard(pattern: string): RegExp {
  const body = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${body}$`, 'i');
}

/** `">5"`, `"<=3"`, `"<>done"`, `"=a*"`, or a plain value meaning equal to it (text ignoring case, with `*` and `?`). */
export function parseCriterion(raw: CellValue): Criterion {
  if (typeof raw !== 'string') {
    return (value) => compareValues(value, raw) === 0 && typeof value === typeof raw;
  }
  const match = /^(<>|<=|>=|<|>|=)?(.*)$/s.exec(raw);
  const op = match?.[1] ?? '=';
  const operand = match?.[2] ?? '';
  const number = toNumber(operand);
  const target: CellValue = operand !== '' && !isError(number) ? number : operand;
  if (typeof target === 'string' && (op === '=' || op === '<>')) {
    const pattern = wildcard(target);
    const equal = (value: CellValue) => (target === '' ? value === null || value === '' : typeof value === 'string' && pattern.test(value));
    return op === '=' ? equal : (value) => !equal(value);
  }
  return (value) => {
    if (value === null || isError(value) || typeof value !== typeof target) {
      return op === '<>';
    }
    const order = compareValues(value, target);
    switch (op) {
      case '<':
        return order < 0;
      case '<=':
        return order <= 0;
      case '>':
        return order > 0;
      case '>=':
        return order >= 0;
      case '<>':
        return order !== 0;
      default:
        return order === 0;
    }
  };
}

function cellsOf(arg: Arg | undefined): CellValue[] {
  if (arg === undefined) {
    return [];
  }
  return isRangeArg(arg) ? arg.rows.flat() : [arg];
}

/** The values of `sumArg` (or of the tested range) where the tested range meets the criterion. */
function selected(rangeArg: Arg | undefined, criterionArg: Arg | undefined, sumArg: Arg | undefined): CellValue[] {
  const tested = cellsOf(rangeArg);
  const criterion = parseCriterion(scalar(criterionArg ?? null));
  const values = sumArg === undefined ? tested : cellsOf(sumArg);
  return tested.flatMap((value, index) => (criterion(value) ? [values[index] ?? null] : []));
}

export const CONDITIONAL_FUNCTIONS: readonly SpreadsheetFunction[] = [
  define({
    name: 'COUNTIF',
    minArgs: 2,
    maxArgs: 2,
    call: ([range, criterion]) => cellsOf(range).filter(parseCriterion(scalar(criterion ?? null))).length,
  }),
  define({
    name: 'SUMIF',
    minArgs: 2,
    maxArgs: 3,
    call: ([range, criterion, sum]) => selected(range, criterion, sum).reduce<number>((total, value) => total + (typeof value === 'number' ? value : 0), 0),
  }),
  define({
    name: 'AVERAGEIF',
    minArgs: 2,
    maxArgs: 3,
    call: ([range, criterion, sum]) => {
      const numbers = selected(range, criterion, sum).filter((value): value is number => typeof value === 'number');
      return numbers.length === 0 ? { kind: 'error', code: '#DIV/0!' } : numbers.reduce((total, value) => total + value, 0) / numbers.length;
    },
  }),
];
