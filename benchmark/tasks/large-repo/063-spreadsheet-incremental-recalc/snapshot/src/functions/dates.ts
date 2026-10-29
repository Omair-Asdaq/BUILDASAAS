import { errorValue, isError } from '../values.js';
import { define, numberArg } from './registry.js';
import type { SpreadsheetFunction } from './registry.js';

const DAY_MS = 86_400_000;
/** Serial day 0: dates are whole days since 30 December 1899, as spreadsheets count them. */
const EPOCH = Date.UTC(1899, 11, 30);

export function toSerial(date: Date): number {
  return (date.getTime() - EPOCH) / DAY_MS;
}

export function fromSerial(serial: number): Date {
  return new Date(EPOCH + Math.floor(serial) * DAY_MS);
}

export function serialOf(year: number, month: number, day: number): number {
  return (Date.UTC(year, month - 1, day) - EPOCH) / DAY_MS;
}

function datePart(name: string, part: (date: Date) => number): SpreadsheetFunction {
  return define({
    name,
    minArgs: 1,
    maxArgs: 1,
    call: ([arg]) => {
      const serial = numberArg(arg ?? null);
      if (isError(serial)) {
        return serial;
      }
      return serial < 0 ? errorValue('#NUM!') : part(fromSerial(serial));
    },
  });
}

function addMonths(serial: number, months: number, endOfMonth: boolean): number {
  const date = fromSerial(serial);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + Math.trunc(months);
  if (endOfMonth) {
    return serialOf(year, month + 2, 0);
  }
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return serialOf(year, month + 1, Math.min(date.getUTCDate(), lastDay));
}

export const DATE_FUNCTIONS: readonly SpreadsheetFunction[] = [
  define({
    name: 'DATE',
    minArgs: 3,
    maxArgs: 3,
    call: ([y, m, d]) => {
      const parts = [numberArg(y ?? null), numberArg(m ?? null), numberArg(d ?? null)];
      const error = parts.find(isError);
      if (error !== undefined) {
        return error;
      }
      const [year, month, day] = parts as number[];
      return serialOf(Math.trunc(year ?? 0), Math.trunc(month ?? 0), Math.trunc(day ?? 0));
    },
  }),
  datePart('YEAR', (date) => date.getUTCFullYear()),
  datePart('MONTH', (date) => date.getUTCMonth() + 1),
  datePart('DAY', (date) => date.getUTCDate()),
  datePart('WEEKDAY', (date) => date.getUTCDay() + 1),
  define({
    name: 'EDATE',
    minArgs: 2,
    maxArgs: 2,
    call: ([start, months]) => {
      const serial = numberArg(start ?? null);
      const count = numberArg(months ?? null);
      return isError(serial) ? serial : isError(count) ? count : addMonths(serial, count, false);
    },
  }),
  define({
    name: 'EOMONTH',
    minArgs: 2,
    maxArgs: 2,
    call: ([start, months]) => {
      const serial = numberArg(start ?? null);
      const count = numberArg(months ?? null);
      return isError(serial) ? serial : isError(count) ? count : addMonths(serial, count, true);
    },
  }),
  define({ name: 'NOW', minArgs: 0, maxArgs: 0, volatile: true, call: (_args, context) => toSerial(context.now()) }),
  define({ name: 'TODAY', minArgs: 0, maxArgs: 0, volatile: true, call: (_args, context) => Math.floor(toSerial(context.now())) }),
  define({ name: 'RAND', minArgs: 0, maxArgs: 0, volatile: true, call: (_args, context) => context.random() }),
  define({
    name: 'RANDBETWEEN',
    minArgs: 2,
    maxArgs: 2,
    volatile: true,
    call: ([low, high], context) => {
      const bottom = numberArg(low ?? null);
      const top = numberArg(high ?? null);
      if (isError(bottom)) {
        return bottom;
      }
      if (isError(top)) {
        return top;
      }
      return top < bottom ? errorValue('#NUM!') : Math.ceil(bottom) + Math.floor(context.random() * (Math.floor(top) - Math.ceil(bottom) + 1));
    },
  }),
];
