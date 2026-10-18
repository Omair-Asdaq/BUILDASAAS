import { PayError } from '../errors.js';

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY = 86_400_000;

/** Days since 1970-01-01 for a `YYYY-MM-DD` date, which must exist. */
export function dayNumber(date: string): number {
  const match = DATE.exec(date);
  if (match === null) {
    throw new PayError('invalid_date', `'${date}' is not a YYYY-MM-DD date`);
  }
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const back = new Date(ms);
  if (back.getUTCMonth() !== Number(match[2]) - 1 || back.getUTCDate() !== Number(match[3])) {
    throw new PayError('invalid_date', `${date} does not exist`);
  }
  return Math.round(ms / DAY);
}

export function fromDayNumber(day: number): string {
  return new Date(day * DAY).toISOString().slice(0, 10);
}

export function checkDate(value: unknown): string {
  if (typeof value !== 'string') {
    throw new PayError('invalid_date', 'a date is a YYYY-MM-DD string');
  }
  dayNumber(value);
  return value;
}

export function addDays(date: string, days: number): string {
  return fromDayNumber(dayNumber(date) + days);
}

/** Days from `a` to `b` (`b - a`). */
export function daysBetween(a: string, b: string): number {
  return dayNumber(b) - dayNumber(a);
}

export function compareDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function minDate(a: string, b: string): string {
  return a <= b ? a : b;
}

export function maxDate(a: string, b: string): string {
  return a >= b ? a : b;
}

/** 0 for Monday through 6 for Sunday. */
export function weekday(date: string): number {
  return (((dayNumber(date) + 3) % 7) + 7) % 7;
}

export function isWeekend(date: string): boolean {
  return weekday(date) >= 5;
}

export function yearOf(date: string): number {
  return Number(date.slice(0, 4));
}

export function monthEnd(year: number, month: number): string {
  return fromDayNumber(dayNumber(`${year}-${String(month).padStart(2, '0')}-01`) + new Date(Date.UTC(year, month, 0)).getUTCDate() - 1);
}

/** Every date from `from` to `to`, both included. */
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let day = dayNumber(from); day <= dayNumber(to); day += 1) {
    out.push(fromDayNumber(day));
  }
  return out;
}

/** The days two inclusive ranges share, or null. */
export function overlap(aFrom: string, aTo: string, bFrom: string, bTo: string): { from: string; to: string } | null {
  const from = maxDate(aFrom, bFrom);
  const to = minDate(aTo, bTo);
  return from <= to ? { from, to } : null;
}

/** Monday of the date's week. */
export function weekStart(date: string): string {
  return addDays(date, -weekday(date));
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Calendar days in a year. */
export function daysInYear(year: number): number {
  return isLeapYear(year) ? 366 : 365;
}
