import type { Payroll } from '../payroll.js';
import { isEmployedOn } from '../model/employee.js';
import { daysBetween } from '../util/dates.js';

/** Hires, leavers and turnover (leavers over average headcount, in percent to 1 decimal) for a calendar year. */
export function turnover(payroll: Payroll, year: number): { hires: number; leavers: number; averageHeadcount: number; rate: number } {
  const employees = [...payroll.employees.values()];
  const hires = employees.filter((employee) => employee.hiredOn.startsWith(`${year}-`)).length;
  const leavers = employees.filter((employee) => employee.terminatedOn?.startsWith(`${year}-`) === true).length;
  const counts = Array.from({ length: 12 }, (_, month) => {
    const date = `${year}-${String(month + 1).padStart(2, '0')}-01`;
    return employees.filter((employee) => isEmployedOn(employee, date)).length;
  });
  const averageHeadcount = Math.round((counts.reduce((total, count) => total + count, 0) / 12) * 10) / 10;
  return { hires, leavers, averageHeadcount, rate: averageHeadcount === 0 ? 0 : Math.round((leavers / averageHeadcount) * 1000) / 10 };
}

/** Each employee's tenure on a date in whole days and years (0 before they join; to the leaving day after). */
export function tenure(payroll: Payroll, date: string): { employee: string; days: number; years: number }[] {
  return [...payroll.employees.values()]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((employee) => {
      const end = employee.terminatedOn !== null && employee.terminatedOn < date ? employee.terminatedOn : date;
      const days = Math.max(0, daysBetween(employee.hiredOn, end) + (end >= employee.hiredOn ? 1 : 0));
      return { employee: employee.id, days, years: Math.floor(days / 365.25) };
    });
}
