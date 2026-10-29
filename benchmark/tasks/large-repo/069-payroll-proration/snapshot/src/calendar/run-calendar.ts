import type { Company } from '../model/company.js';
import { addDays } from '../util/dates.js';
import { isWorkingDay } from './holidays.js';
import { periodsOf } from './periods.js';

export interface RunDates {
  readonly period: string;
  readonly start: string;
  readonly end: string;
  /** Time and leave for the period must be in by this day. */
  readonly cutoff: string;
  /** The run must be approved by this day for the bank to pay on time. */
  readonly approveBy: string;
  readonly payDate: string;
}

/** `days` working days before `date`. */
export function workingDaysBefore(company: Company, date: string, days: number): string {
  let current = date;
  let left = days;
  while (left > 0) {
    current = addDays(current, -1);
    if (isWorkingDay(company, current)) {
      left -= 1;
    }
  }
  return current;
}

/** The year's payroll calendar: cut-off 4 and approval 2 working days before each pay date. */
export function runCalendar(company: Company, year: number): RunDates[] {
  return periodsOf(company, year).map((period) => ({
    period: period.id,
    start: period.start,
    end: period.end,
    cutoff: workingDaysBefore(company, period.payDate, 4),
    approveBy: workingDaysBefore(company, period.payDate, 2),
    payDate: period.payDate,
  }));
}
