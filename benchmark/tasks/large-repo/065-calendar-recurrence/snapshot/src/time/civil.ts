import { CalendarError } from '../errors.js';

/** A day on the calendar, with no zone: month 1 to 12. */
export interface LocalDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

export const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;
export type WeekdayCode = (typeof WEEKDAYS)[number];

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
}

export function daysInYear(year: number): number {
  return isLeapYear(year) ? 366 : 365;
}

/** Days since 1970-01-01 (negative before it). Howard Hinnant's algorithm. */
export function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

export function civilFromDays(days: number): LocalDate {
  const z = days + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return { year: yoe + era * 400 + (month <= 2 ? 1 : 0), month, day };
}

export function checkDate(date: LocalDate): LocalDate {
  const { year, month, day } = date;
  if (!Number.isInteger(year) || year < 1 || year > 9999 || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new CalendarError('invalid_date', `${year}-${month}-${day} is not a date`);
  }
  if (!Number.isInteger(day) || day < 1 || day > daysInMonth(year, month)) {
    throw new CalendarError('invalid_date', `${year}-${month} has no day ${day}`);
  }
  return date;
}

/** 0 is Sunday, 6 Saturday. */
export function dayOfWeek(date: LocalDate): number {
  return (((daysFromCivil(date.year, date.month, date.day) + 4) % 7) + 7) % 7;
}

export function addDays(date: LocalDate, days: number): LocalDate {
  return civilFromDays(daysFromCivil(date.year, date.month, date.day) + days);
}

/** The same day `months` later, pulled back to the month's last day when it has fewer days. */
export function addMonths(date: LocalDate, months: number): LocalDate {
  const index = date.year * 12 + (date.month - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return { year, month, day: Math.min(date.day, daysInMonth(year, month)) };
}

export function compareDates(a: LocalDate, b: LocalDate): number {
  return a.year - b.year || a.month - b.month || a.day - b.day;
}

export function sameDate(a: LocalDate, b: LocalDate): boolean {
  return compareDates(a, b) === 0;
}

/** Days from `a` to `b`. */
export function daysBetween(a: LocalDate, b: LocalDate): number {
  return daysFromCivil(b.year, b.month, b.day) - daysFromCivil(a.year, a.month, a.day);
}

export function dayOfYear(date: LocalDate): number {
  return daysBetween({ year: date.year, month: 1, day: 1 }, date) + 1;
}

/** The `n`-th `weekday` of a month (`n` from 1), or counting from the end when `n` is negative; `null` if there is none. */
export function nthWeekdayOfMonth(year: number, month: number, weekday: number, n: number): LocalDate | null {
  if (n === 0) {
    return null;
  }
  if (n > 0) {
    const first = dayOfWeek({ year, month, day: 1 });
    const day = 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
    return day <= daysInMonth(year, month) ? { year, month, day } : null;
  }
  const lastDay = daysInMonth(year, month);
  const last = dayOfWeek({ year, month, day: lastDay });
  const day = lastDay - ((last - weekday + 7) % 7) + (n + 1) * 7;
  return day >= 1 ? { year, month, day } : null;
}

export function formatDate(date: LocalDate): string {
  return `${String(date.year).padStart(4, '0')}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
}

export function parseDate(text: string): LocalDate {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (match === null) {
    throw new CalendarError('invalid_date', `'${text}' is not a date (YYYY-MM-DD)`);
  }
  return checkDate({ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) });
}

/** Monday of the week holding `date`, weeks starting on `weekStart` (0 Sunday … 6 Saturday). */
export function startOfWeek(date: LocalDate, weekStart = 1): LocalDate {
  return addDays(date, -((dayOfWeek(date) - weekStart + 7) % 7));
}
