import { PayError } from '../errors.js';
import type { Company } from '../model/company.js';
import { addDays, compareDates, dayNumber, fromDayNumber, monthEnd, yearOf } from '../util/dates.js';
import { previousWorkingDay } from './holidays.js';

export interface PayPeriod {
  /** `YYYY-NN`: the year and the period's number in it. */
  readonly id: string;
  readonly year: number;
  readonly number: number;
  readonly start: string;
  readonly end: string;
  readonly payDate: string;
}

function period(company: Company, year: number, number: number, start: string, end: string, payDate: string): PayPeriod {
  return { id: `${year}-${String(number).padStart(2, '0')}`, year, number, start, end, payDate: previousWorkingDay(company, payDate) };
}

/** A year's pay periods: those ending in the year. */
export function periodsOf(company: Company, year: number): PayPeriod[] {
  const out: PayPeriod[] = [];
  if (company.schedule === 'monthly') {
    for (let month = 1; month <= 12; month += 1) {
      const start = `${year}-${String(month).padStart(2, '0')}-01`;
      const end = monthEnd(year, month);
      out.push(period(company, year, month, start, end, end));
    }
    return out;
  }
  if (company.schedule === 'semi-monthly') {
    for (let month = 1; month <= 12; month += 1) {
      const mm = String(month).padStart(2, '0');
      const end = monthEnd(year, month);
      out.push(period(company, year, month * 2 - 1, `${year}-${mm}-01`, `${year}-${mm}-15`, `${year}-${mm}-15`));
      out.push(period(company, year, month * 2, `${year}-${mm}-16`, end, end));
    }
    return out;
  }
  // Periods run back to back from the anchor (before it too); a year has those ending in it.
  const length = company.schedule === 'biweekly' ? 14 : 7;
  const anchor = dayNumber(company.anchor);
  const yearStart = dayNumber(`${year}-01-01`);
  const yearEnd = dayNumber(`${year}-12-31`);
  let number = 1;
  for (let k = Math.ceil((yearStart - anchor - length + 1) / length); anchor + k * length + length - 1 <= yearEnd; k += 1) {
    const from = fromDayNumber(anchor + k * length);
    const to = addDays(from, length - 1);
    out.push(period(company, year, number, from, to, addDays(to, company.payLagDays)));
    number += 1;
  }
  return out;
}

/** The period with an id like `2026-03`. */
export function periodById(company: Company, id: string): PayPeriod {
  const match = /^(\d{4})-(\d{2})$/.exec(id);
  const found = match === null ? undefined : periodsOf(company, Number(match[1])).find((candidate) => candidate.id === id);
  if (found === undefined) {
    throw new PayError('unknown_period', `no pay period ${id}`);
  }
  return found;
}

/** The period a date falls in. */
export function periodContaining(company: Company, date: string): PayPeriod {
  for (const year of [yearOf(date), yearOf(date) + 1]) {
    const found = periodsOf(company, year).find((candidate) => compareDates(candidate.start, date) <= 0 && compareDates(date, candidate.end) <= 0);
    if (found !== undefined) {
      return found;
    }
  }
  throw new PayError('unknown_period', `no pay period contains ${date}`);
}

/** The periods from the one containing `from` to the one containing `to`. */
export function periodsBetween(company: Company, from: string, to: string): PayPeriod[] {
  const out: PayPeriod[] = [];
  for (let current = periodContaining(company, from); compareDates(current.start, to) <= 0; current = periodContaining(company, addDays(current.end, 1))) {
    out.push(current);
  }
  return out;
}
