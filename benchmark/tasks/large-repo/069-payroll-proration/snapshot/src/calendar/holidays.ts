import type { Company } from '../model/company.js';
import { addDays, eachDay, isWeekend } from '../util/dates.js';

export function isHoliday(company: Company, date: string): boolean {
  return company.holidays.includes(date);
}

/** Monday to Friday and not a company holiday. */
export function isWorkingDay(company: Company, date: string): boolean {
  return !isWeekend(date) && !isHoliday(company, date);
}

/** Working days from `from` to `to`, both included (0 when `to` is before `from`). */
export function workingDays(company: Company, from: string, to: string): number {
  return from > to ? 0 : eachDay(from, to).filter((date) => isWorkingDay(company, date)).length;
}

/** The date itself if it is a working day, else the nearest working day before it. */
export function previousWorkingDay(company: Company, date: string): string {
  let current = date;
  while (!isWorkingDay(company, current)) {
    current = addDays(current, -1);
  }
  return current;
}

export function nextWorkingDay(company: Company, date: string): string {
  let current = date;
  while (!isWorkingDay(company, current)) {
    current = addDays(current, 1);
  }
  return current;
}
