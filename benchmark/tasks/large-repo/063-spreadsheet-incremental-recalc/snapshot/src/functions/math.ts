import { errorValue, isError } from '../values.js';
import { define, flatten, numberArg, numbersOf } from './registry.js';
import type { SpreadsheetFunction } from './registry.js';

function roundTo(value: number, digits: number, mode: 'nearest' | 'up' | 'down'): number {
  const factor = 10 ** digits;
  const scaled = Math.abs(value) * factor;
  // Correct for binary representation: 1.005 * 100 is 100.49999999999999.
  const nudged = Number(scaled.toPrecision(15));
  const rounded = mode === 'nearest' ? Math.round(nudged) : mode === 'up' ? Math.ceil(nudged) : Math.floor(nudged);
  return (Math.sign(value) * rounded) / factor;
}

function rounding(name: string, mode: 'nearest' | 'up' | 'down'): SpreadsheetFunction {
  return define({
    name,
    minArgs: 1,
    maxArgs: 2,
    call: ([value, digits]) => {
      const number = numberArg(value ?? null);
      const places = digits === undefined ? 0 : numberArg(digits);
      if (isError(number)) {
        return number;
      }
      if (isError(places)) {
        return places;
      }
      return roundTo(number, Math.trunc(places), mode);
    },
  });
}

function unary(name: string, fn: (value: number) => number | null): SpreadsheetFunction {
  return define({
    name,
    minArgs: 1,
    maxArgs: 1,
    call: ([arg]) => {
      const number = numberArg(arg ?? null);
      if (isError(number)) {
        return number;
      }
      const result = fn(number);
      return result === null || !Number.isFinite(result) ? errorValue('#NUM!') : result;
    },
  });
}

export const MATH_FUNCTIONS: readonly SpreadsheetFunction[] = [
  define({
    name: 'SUM',
    minArgs: 1,
    maxArgs: 255,
    call: (args) => {
      const numbers = numbersOf(args);
      return isError(numbers) ? numbers : numbers.reduce((sum, value) => sum + value, 0);
    },
  }),
  define({
    name: 'PRODUCT',
    minArgs: 1,
    maxArgs: 255,
    call: (args) => {
      const numbers = numbersOf(args);
      return isError(numbers) ? numbers : numbers.reduce((product, value) => product * value, 1);
    },
  }),
  define({
    name: 'AVERAGE',
    minArgs: 1,
    maxArgs: 255,
    call: (args) => {
      const numbers = numbersOf(args);
      if (isError(numbers)) {
        return numbers;
      }
      return numbers.length === 0 ? errorValue('#DIV/0!') : numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
    },
  }),
  define({
    name: 'MIN',
    minArgs: 1,
    maxArgs: 255,
    call: (args) => {
      const numbers = numbersOf(args);
      return isError(numbers) ? numbers : numbers.length === 0 ? 0 : Math.min(...numbers);
    },
  }),
  define({
    name: 'MAX',
    minArgs: 1,
    maxArgs: 255,
    call: (args) => {
      const numbers = numbersOf(args);
      return isError(numbers) ? numbers : numbers.length === 0 ? 0 : Math.max(...numbers);
    },
  }),
  define({ name: 'COUNT', minArgs: 1, maxArgs: 255, call: (args) => flatten(args).filter((value) => typeof value === 'number').length }),
  define({ name: 'COUNTA', minArgs: 1, maxArgs: 255, call: (args) => flatten(args).filter((value) => value !== null && value !== '').length }),
  define({ name: 'COUNTBLANK', minArgs: 1, maxArgs: 1, call: (args) => flatten(args).filter((value) => value === null || value === '').length }),
  rounding('ROUND', 'nearest'),
  rounding('ROUNDUP', 'up'),
  rounding('ROUNDDOWN', 'down'),
  unary('ABS', Math.abs),
  unary('INT', Math.floor),
  unary('SQRT', (value) => (value < 0 ? null : Math.sqrt(value))),
  unary('LN', (value) => (value <= 0 ? null : Math.log(value))),
  unary('EXP', Math.exp),
  define({
    name: 'MOD',
    minArgs: 2,
    maxArgs: 2,
    call: ([a, b]) => {
      const number = numberArg(a ?? null);
      const divisor = numberArg(b ?? null);
      if (isError(number)) {
        return number;
      }
      if (isError(divisor)) {
        return divisor;
      }
      if (divisor === 0) {
        return errorValue('#DIV/0!');
      }
      // The result takes the divisor's sign, as spreadsheets do: MOD(-3, 2) is 1.
      return number - divisor * Math.floor(number / divisor);
    },
  }),
  define({
    name: 'POWER',
    minArgs: 2,
    maxArgs: 2,
    call: ([a, b]) => {
      const base = numberArg(a ?? null);
      const exponent = numberArg(b ?? null);
      if (isError(base)) {
        return base;
      }
      if (isError(exponent)) {
        return exponent;
      }
      const result = base ** exponent;
      return Number.isFinite(result) ? result : errorValue('#NUM!');
    },
  }),
  define({ name: 'PI', minArgs: 0, maxArgs: 0, call: () => Math.PI }),
];
