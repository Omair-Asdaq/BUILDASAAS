import { SqlError } from '../errors.js';
import { formatValue, numeric, typeOf } from '../values.js';
import type { Value } from '../values.js';
import type { SqlFunction } from './registry.js';

function text(name: string, value: Value): string | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new SqlError('type_error', `${name} takes a text, not a ${typeOf(value)}`);
  }
  return value;
}

function integer(name: string, value: Value): number | null {
  if (value === null) {
    return null;
  }
  const number = numeric(value);
  if (number === null || !Number.isInteger(number)) {
    throw new SqlError('type_error', `${name} takes an integer, not a ${typeOf(value)}`);
  }
  return number;
}

export const TEXT_FUNCTIONS: readonly SqlFunction[] = [
  {
    name: 'UPPER',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => text('UPPER', value ?? null)?.toUpperCase() ?? null,
  },
  {
    name: 'LOWER',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => text('LOWER', value ?? null)?.toLowerCase() ?? null,
  },
  {
    name: 'LENGTH',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => {
      if (value === null || value === undefined) {
        return null;
      }
      return Array.from(typeof value === 'string' ? value : formatValue(value)).length;
    },
  },
  {
    name: 'TRIM',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => text('TRIM', value ?? null)?.trim() ?? null,
  },
  {
    name: 'SUBSTR',
    minArgs: 2,
    maxArgs: 3,
    call: ([value, from, length]) => {
      const source = text('SUBSTR', value ?? null);
      const start = integer('SUBSTR', from ?? null);
      const count = length === undefined ? undefined : integer('SUBSTR', length);
      if (source === null || start === null || count === null) {
        return null;
      }
      const chars = Array.from(source);
      const begin = start > 0 ? start - 1 : Math.max(chars.length + start, 0);
      return chars.slice(begin, count === undefined ? undefined : begin + Math.max(count, 0)).join('');
    },
  },
  {
    name: 'REPLACE',
    minArgs: 3,
    maxArgs: 3,
    call: ([value, search, replacement]) => {
      const source = text('REPLACE', value ?? null);
      const find = text('REPLACE', search ?? null);
      const by = text('REPLACE', replacement ?? null);
      if (source === null || find === null || by === null) {
        return null;
      }
      return find === '' ? source : source.split(find).join(by);
    },
  },
  {
    name: 'INSTR',
    minArgs: 2,
    maxArgs: 2,
    call: ([value, search]) => {
      const source = text('INSTR', value ?? null);
      const find = text('INSTR', search ?? null);
      if (source === null || find === null) {
        return null;
      }
      const index = source.indexOf(find);
      return index === -1 ? 0 : Array.from(source.slice(0, index)).length + 1;
    },
  },
];
