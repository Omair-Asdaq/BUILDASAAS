import { LedgerError } from './errors.js';

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A day is `YYYY-MM-DD` and a real calendar date. Days compare as strings. */
export function assertDay(day: string): void {
  const match = DAY.exec(day);
  if (match === null) {
    throw new LedgerError('invalid_day', `not a day: ${day}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, date));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== date
  ) {
    throw new LedgerError('invalid_day', `not a calendar date: ${day}`);
  }
}

export function compareDays(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isOnOrBefore(day: string, limit: string): boolean {
  return compareDays(day, limit) <= 0;
}
