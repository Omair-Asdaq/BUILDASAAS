import { errorValue, isError } from '../values.js';
import { define, numberArg, numbersOf } from './registry.js';
import type { SpreadsheetFunction } from './registry.js';

function sorted(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

function variance(values: readonly number[]): number | null {
  if (values.length < 2) {
    return null;
  }
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
}

function kth(name: string, fromTop: boolean): SpreadsheetFunction {
  return define({
    name,
    minArgs: 2,
    maxArgs: 2,
    call: ([range, kArg]) => {
      const numbers = numbersOf(range === undefined ? [] : [range]);
      const k = numberArg(kArg ?? null);
      if (isError(numbers)) {
        return numbers;
      }
      if (isError(k)) {
        return k;
      }
      const ordered = sorted(numbers);
      const index = fromTop ? ordered.length - Math.trunc(k) : Math.trunc(k) - 1;
      return k < 1 || k > ordered.length ? errorValue('#NUM!') : (ordered[index] ?? errorValue('#NUM!'));
    },
  });
}

export const STATS_FUNCTIONS: readonly SpreadsheetFunction[] = [
  define({
    name: 'MEDIAN',
    minArgs: 1,
    maxArgs: 255,
    call: (args) => {
      const numbers = numbersOf(args);
      if (isError(numbers)) {
        return numbers;
      }
      if (numbers.length === 0) {
        return errorValue('#NUM!');
      }
      const ordered = sorted(numbers);
      const middle = Math.floor(ordered.length / 2);
      return ordered.length % 2 === 1 ? (ordered[middle] ?? 0) : ((ordered[middle - 1] ?? 0) + (ordered[middle] ?? 0)) / 2;
    },
  }),
  define({
    name: 'VAR',
    minArgs: 1,
    maxArgs: 255,
    call: (args) => {
      const numbers = numbersOf(args);
      return isError(numbers) ? numbers : (variance(numbers) ?? errorValue('#DIV/0!'));
    },
  }),
  define({
    name: 'STDEV',
    minArgs: 1,
    maxArgs: 255,
    call: (args) => {
      const numbers = numbersOf(args);
      if (isError(numbers)) {
        return numbers;
      }
      const value = variance(numbers);
      return value === null ? errorValue('#DIV/0!') : Math.sqrt(value);
    },
  }),
  kth('LARGE', true),
  kth('SMALL', false),
  define({
    name: 'RANK',
    minArgs: 2,
    maxArgs: 3,
    call: ([valueArg, range, orderArg]) => {
      const value = numberArg(valueArg ?? null);
      const numbers = numbersOf(range === undefined ? [] : [range]);
      const order = orderArg === undefined ? 0 : numberArg(orderArg);
      if (isError(value)) {
        return value;
      }
      if (isError(numbers)) {
        return numbers;
      }
      if (isError(order)) {
        return order;
      }
      if (!numbers.includes(value)) {
        return errorValue('#N/A');
      }
      return 1 + numbers.filter((other) => (order === 0 ? other > value : other < value)).length;
    },
  }),
];
