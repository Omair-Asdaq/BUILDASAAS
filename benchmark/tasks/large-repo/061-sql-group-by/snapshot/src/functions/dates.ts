import { SqlError } from '../errors.js';
import { numeric, typeOf } from '../values.js';
import type { Value } from '../values.js';
import type { SqlFunction } from './registry.js';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})/;

/** A `YYYY-MM-DD` text (anything after the date, such as a time, is ignored) as UTC midnight. */
function parseDay(name: string, value: Value): Date | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new SqlError('type_error', `${name} takes a date text, not a ${typeOf(value)}`);
  }
  const match = ISO_DATE.exec(value);
  if (match === null) {
    throw new SqlError('type_error', `${name}: '${value}' is not a YYYY-MM-DD date`);
  }
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (date.getUTCMonth() !== Number(match[2]) - 1) {
    throw new SqlError('type_error', `${name}: '${value}' is not a real date`);
  }
  return date;
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export const DATE_FUNCTIONS: readonly SqlFunction[] = [
  {
    name: 'YEAR',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => parseDay('YEAR', value ?? null)?.getUTCFullYear() ?? null,
  },
  {
    name: 'MONTH',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => {
      const date = parseDay('MONTH', value ?? null);
      return date === null ? null : date.getUTCMonth() + 1;
    },
  },
  {
    name: 'DAY',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => parseDay('DAY', value ?? null)?.getUTCDate() ?? null,
  },
  {
    /** `YYYY-MM`: the month a date falls in, as text. */
    name: 'YEAR_MONTH',
    minArgs: 1,
    maxArgs: 1,
    call: ([value]) => {
      const date = parseDay('YEAR_MONTH', value ?? null);
      return date === null ? null : isoDay(date).slice(0, 7);
    },
  },
  {
    name: 'DATE_ADD',
    minArgs: 2,
    maxArgs: 2,
    call: ([value, days]) => {
      const date = parseDay('DATE_ADD', value ?? null);
      const count = numeric(days ?? null);
      if (date === null || count === null) {
        return null;
      }
      if (!Number.isInteger(count)) {
        throw new SqlError('type_error', 'DATE_ADD adds a whole number of days');
      }
      return isoDay(new Date(date.getTime() + count * 86_400_000));
    },
  },
  {
    name: 'DAYS_BETWEEN',
    minArgs: 2,
    maxArgs: 2,
    call: ([from, to]) => {
      const start = parseDay('DAYS_BETWEEN', from ?? null);
      const end = parseDay('DAYS_BETWEEN', to ?? null);
      return start === null || end === null ? null : Math.round((end.getTime() - start.getTime()) / 86_400_000);
    },
  },
];
