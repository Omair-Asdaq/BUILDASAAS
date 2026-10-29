import { LedgerError, ensure } from './errors.js';

/** A calendar date, `YYYY-MM-DD`. */
export type IsoDate = string;
/** A calendar month, `YYYY-MM`. */
export type PeriodId = string;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PERIOD = /^(\d{4})-(\d{2})$/;

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  const lengths = [31, isLeap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const days = lengths[month - 1];
  if (days === undefined) {
    throw new LedgerError('invalid_period', `month ${month} does not exist`);
  }
  return days;
}

/** Refuses anything that is not a real calendar date. */
export function parseDate(text: string): IsoDate {
  const match = DATE.exec(text);
  ensure(match !== null, 'invalid_date', `'${text}' is not a YYYY-MM-DD date`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  ensure(month >= 1 && month <= 12, 'invalid_date', `'${text}' has no month ${month}`);
  ensure(day >= 1 && day <= daysInMonth(year, month), 'invalid_date', `'${text}' has no day ${day}`);
  return text;
}

export function parsePeriod(text: string): PeriodId {
  const match = PERIOD.exec(text);
  ensure(match !== null, 'invalid_period', `'${text}' is not a YYYY-MM period`);
  const month = Number(match[2]);
  ensure(month >= 1 && month <= 12, 'invalid_period', `'${text}' has no month ${month}`);
  return text;
}

export function periodOf(date: IsoDate): PeriodId {
  return parseDate(date).slice(0, 7);
}

function parts(period: PeriodId): { year: number; month: number } {
  parsePeriod(period);
  return { year: Number(period.slice(0, 4)), month: Number(period.slice(5, 7)) };
}

function pad(value: number, width: number): string {
  return value.toString().padStart(width, '0');
}

export function firstDay(period: PeriodId): IsoDate {
  return `${period}-01`;
}

export function lastDay(period: PeriodId): IsoDate {
  const { year, month } = parts(period);
  return `${period}-${pad(daysInMonth(year, month), 2)}`;
}

export function nextPeriod(period: PeriodId): PeriodId {
  const { year, month } = parts(period);
  return month === 12 ? `${pad(year + 1, 4)}-01` : `${pad(year, 4)}-${pad(month + 1, 2)}`;
}

export function previousPeriod(period: PeriodId): PeriodId {
  const { year, month } = parts(period);
  return month === 1 ? `${pad(year - 1, 4)}-12` : `${pad(year, 4)}-${pad(month - 1, 2)}`;
}

/** Every period from `from` to `to`, both included, in order; empty when `from` is after `to`. */
export function periodsBetween(from: PeriodId, to: PeriodId): PeriodId[] {
  const out: PeriodId[] = [];
  for (let period = parsePeriod(from); period <= parsePeriod(to); period = nextPeriod(period)) {
    out.push(period);
  }
  return out;
}

export function isYearEnd(period: PeriodId): boolean {
  return parts(period).month === 12;
}

export function yearOf(period: PeriodId): number {
  return parts(period).year;
}

/** Negative, zero or positive, as `a` is before, the same as, or after `b`. Works for dates and periods. */
export function compareIso(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function addDays(date: IsoDate, days: number): IsoDate {
  const [year, month, day] = parseDate(date).split('-').map(Number) as [number, number, number];
  const time = Date.UTC(year, month - 1, day) + days * 86_400_000;
  return new Date(time).toISOString().slice(0, 10);
}

export function daysBetween(a: IsoDate, b: IsoDate): number {
  const toTime = (date: IsoDate): number => {
    const [year, month, day] = parseDate(date).split('-').map(Number) as [number, number, number];
    return Date.UTC(year, month - 1, day);
  };
  return Math.round((toTime(b) - toTime(a)) / 86_400_000);
}
