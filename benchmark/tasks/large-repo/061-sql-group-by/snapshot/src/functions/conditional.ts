import { formatValue, sqlEquals, typeOf } from '../values.js';
import type { Value } from '../values.js';
import type { SqlFunction } from './registry.js';

export const CONDITIONAL_FUNCTIONS: readonly SqlFunction[] = [
  {
    name: 'COALESCE',
    minArgs: 1,
    maxArgs: null,
    call: (args) => args.find((value) => value !== null) ?? null,
  },
  {
    name: 'IFNULL',
    minArgs: 2,
    maxArgs: 2,
    call: ([value, fallback]) => (value === null || value === undefined ? (fallback ?? null) : value),
  },
  {
    name: 'NULLIF',
    minArgs: 2,
    maxArgs: 2,
    call: ([value, other]) => (sqlEquals(value ?? null, other ?? null) === true ? null : (value ?? null)),
  },
  {
    name: 'TYPEOF',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => typeOf(value ?? null),
  },
  {
    name: 'PRINTF',
    minArgs: 1,
    maxArgs: null,
    call: ([format, ...args]) => {
      if (format === null || format === undefined) {
        return null;
      }
      let next = 0;
      return formatValue(format).replace(/%[sd%]/g, (token) => {
        if (token === '%%') {
          return '%';
        }
        const value: Value = args[next++] ?? null;
        return token === '%d' && typeof value === 'number' ? String(Math.trunc(value)) : formatValue(value);
      });
    },
  },
];
