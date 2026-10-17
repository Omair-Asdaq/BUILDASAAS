import { StockError } from '../errors.js';

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY = 86_400_000;

/** Days since 1970-01-01 for a `YYYY-MM-DD` date, which must exist. */
export function dayNumber(date: string): number {
  const match = DATE.exec(date);
  if (match === null) {
    throw new StockError('invalid_date', `'${date}' is not a YYYY-MM-DD date`);
  }
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const back = new Date(ms);
  if (back.getUTCFullYear() !== Number(match[1]) || back.getUTCMonth() !== Number(match[2]) - 1 || back.getUTCDate() !== Number(match[3])) {
    throw new StockError('invalid_date', `${date} does not exist`);
  }
  return Math.round(ms / DAY);
}

export function fromDayNumber(day: number): string {
  return new Date(day * DAY).toISOString().slice(0, 10);
}

export function checkDate(date: unknown): string {
  if (typeof date !== 'string') {
    throw new StockError('invalid_date', 'a date is a YYYY-MM-DD string');
  }
  dayNumber(date);
  return date;
}

export function addDays(date: string, days: number): string {
  return fromDayNumber(dayNumber(date) + days);
}

/** `b - a` in days. */
export function daysBetween(a: string, b: string): number {
  return dayNumber(b) - dayNumber(a);
}

export function compareDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Monday of the date's ISO week. */
export function weekStart(date: string): string {
  const day = dayNumber(date);
  const weekday = (((day + 3) % 7) + 7) % 7;
  return fromDayNumber(day - weekday);
}
