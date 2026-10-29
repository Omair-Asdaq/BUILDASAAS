import { errorValue, isError, toBoolean } from '../values.js';
import { define, flatten, scalar } from './registry.js';
import type { Arg, SpreadsheetFunction } from './registry.js';

function booleansOf(args: readonly Arg[]): boolean[] | ReturnType<typeof errorValue> {
  const out: boolean[] = [];
  for (const value of flatten(args)) {
    if (value === null) {
      continue;
    }
    const bool = toBoolean(value);
    if (isError(bool)) {
      return bool;
    }
    out.push(bool);
  }
  return out;
}

function is(name: string, test: (value: ReturnType<typeof scalar>) => boolean): SpreadsheetFunction {
  return define({ name, minArgs: 1, maxArgs: 1, call: ([arg]) => test(scalar(arg ?? null)) });
}

export const LOGIC_FUNCTIONS: readonly SpreadsheetFunction[] = [
  define({
    name: 'IF',
    minArgs: 2,
    maxArgs: 3,
    lazy: true,
    call: ([condition, whenTrue, whenFalse]) => {
      const test = toBoolean(scalar(condition ? condition() : null));
      if (isError(test)) {
        return test;
      }
      if (test) {
        return whenTrue ? scalar(whenTrue()) : true;
      }
      return whenFalse ? scalar(whenFalse()) : false;
    },
  }),
  define({
    name: 'IFERROR',
    minArgs: 2,
    maxArgs: 2,
    lazy: true,
    call: ([value, fallback]) => {
      const result = scalar(value ? value() : null);
      return isError(result) ? scalar(fallback ? fallback() : null) : result;
    },
  }),
  define({
    name: 'AND',
    minArgs: 1,
    maxArgs: 255,
    call: (args) => {
      const values = booleansOf(args);
      return isError(values) ? values : values.length === 0 ? errorValue('#VALUE!') : values.every(Boolean);
    },
  }),
  define({
    name: 'OR',
    minArgs: 1,
    maxArgs: 255,
    call: (args) => {
      const values = booleansOf(args);
      return isError(values) ? values : values.length === 0 ? errorValue('#VALUE!') : values.some(Boolean);
    },
  }),
  define({
    name: 'NOT',
    minArgs: 1,
    maxArgs: 1,
    call: ([arg]) => {
      const value = toBoolean(scalar(arg ?? null));
      return isError(value) ? value : !value;
    },
  }),
  is('ISBLANK', (value) => value === null),
  is('ISERROR', (value) => isError(value)),
  is('ISNUMBER', (value) => typeof value === 'number'),
  is('ISTEXT', (value) => typeof value === 'string'),
  define({ name: 'NA', minArgs: 0, maxArgs: 0, call: () => errorValue('#N/A') }),
];
