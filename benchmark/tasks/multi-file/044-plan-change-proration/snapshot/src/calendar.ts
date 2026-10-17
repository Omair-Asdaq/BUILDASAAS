import { BillingError } from './errors.js';

/**
 * Days are calendar dates, `YYYY-MM-DD`, in UTC. A period runs from its start (included) to its end
 * (excluded), so a period's length in days is `daysBetween(start, end)`.
 */
export interface Period {
  readonly start: string;
  readonly end: string;
}

export type Interval = 'month' | 'year';

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

function fromUtc(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

function toUtc(day: string): number {
  const match = DAY.exec(day);
  if (match === null) {
    throw new BillingError('invalid_day', `'${day}' is not a YYYY-MM-DD day`);
  }
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (fromUtc(time) !== day) {
    throw new BillingError('invalid_day', `'${day}' is not a day on the calendar`);
  }
  return time;
}

export function assertDay(day: string): string {
  toUtc(day);
  return day;
}

export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / MS_PER_DAY);
}

export function addDays(day: string, days: number): string {
  return fromUtc(toUtc(day) + days * MS_PER_DAY);
}

/** Negative, zero or positive as `a` is before, on or after `b`. */
export function compareDays(a: string, b: string): number {
  return Math.sign(toUtc(a) - toUtc(b));
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * The day `months` calendar months after `day`, on `anchorDay` of that month, or on its last day when the
 * month is shorter. With an anchor of 31, the month after January 31 ends on February 28 (29 in a leap
 * year), and the one after that on March 31.
 */
export function addMonths(day: string, months: number, anchorDay: number): string {
  assertDay(day);
  const monthIndex = Number(day.slice(5, 7)) - 1 + months;
  const year = Number(day.slice(0, 4)) + Math.floor(monthIndex / 12);
  const month = (((monthIndex % 12) + 12) % 12) + 1;
  const dayOfMonth = Math.min(anchorDay, daysInMonth(year, month));
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(dayOfMonth).padStart(2, '0')}`;
}

/** The period that starts on `start` and lasts one `interval`, ending on the anchor day. */
export function periodFrom(start: string, interval: Interval, anchorDay: number): Period {
  return { start, end: addMonths(start, interval === 'month' ? 1 : 12, anchorDay) };
}

export function contains(period: Period, day: string): boolean {
  return compareDays(period.start, day) <= 0 && compareDays(day, period.end) < 0;
}
