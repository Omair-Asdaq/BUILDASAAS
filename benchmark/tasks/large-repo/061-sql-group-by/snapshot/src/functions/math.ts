import { SqlError } from '../errors.js';
import { Real, numeric, real, typeOf } from '../values.js';
import type { Value } from '../values.js';
import type { SqlFunction } from './registry.js';

function number(name: string, value: Value): number | null {
  if (value === null) {
    return null;
  }
  const result = numeric(value);
  if (result === null) {
    throw new SqlError('type_error', `${name} takes a number, not a ${typeOf(value)}`);
  }
  return result;
}

/** Half away from zero, at `digits` decimal places. */
export function roundHalfAway(value: number, digits: number): number {
  const factor = 10 ** digits;
  const scaled = Math.abs(value) * factor;
  const rounded = Math.floor(scaled + 0.5 + 1e-9) / factor;
  return value < 0 ? -rounded : rounded;
}

export const MATH_FUNCTIONS: readonly SqlFunction[] = [
  {
    name: 'ABS',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => {
      const n = number('ABS', value ?? null);
      if (n === null) {
        return null;
      }
      return value instanceof Real || typeOf(value ?? null) === 'real' ? real(Math.abs(n)) : Math.abs(n);
    },
  },
  {
    name: 'ROUND',
    minArgs: 1,
    maxArgs: 2,
    call: ([value, digits]) => {
      const n = number('ROUND', value ?? null);
      const places = digits === undefined ? 0 : number('ROUND', digits);
      if (n === null || places === null) {
        return null;
      }
      return real(roundHalfAway(n, Math.trunc(places)));
    },
  },
  {
    name: 'FLOOR',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => {
      const n = number('FLOOR', value ?? null);
      return n === null ? null : Math.floor(n);
    },
  },
  {
    name: 'CEIL',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => {
      const n = number('CEIL', value ?? null);
      return n === null ? null : Math.ceil(n);
    },
  },
  {
    name: 'SIGN',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => {
      const n = number('SIGN', value ?? null);
      return n === null ? null : Math.sign(n);
    },
  },
];
