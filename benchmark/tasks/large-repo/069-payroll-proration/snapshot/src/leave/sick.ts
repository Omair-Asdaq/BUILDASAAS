import type { Payroll } from '../payroll.js';
import { workingDays } from '../calendar/holidays.js';
import { maxDate, minDate } from '../util/dates.js';

export interface SickPolicy {
  /** Hourly employees earn one hour of sick time per this many hours worked. */
  readonly hoursWorkedPerHour: number;
  /** Salaried employees earn this many hours per calendar month employed (any part of it). */
  readonly salariedHoursPerMonth: number;
  /** At most this many hours a calendar year. */
  readonly yearlyCap: number;
  /** Hours a sick working day uses. */
  readonly hoursPerDay: number;
}

export const DEFAULT_SICK_POLICY: SickPolicy = { hoursWorkedPerHour: 30, salariedHoursPerMonth: 8, yearlyCap: 48, hoursPerDay: 8 };

/** Sick hours earned and used in a calendar year up to a date. */
export function sickBalance(payroll: Payroll, employeeId: string, asOf: string, policy: SickPolicy = DEFAULT_SICK_POLICY): { earned: number; used: number; left: number } {
  const employee = payroll.employee(employeeId);
  const year = asOf.slice(0, 4);
  const from = maxDate(`${year}-01-01`, employee.hiredOn);
  const to = minDate(asOf, employee.terminatedOn ?? asOf);
  let earned = 0;
  if (from <= to) {
    const contract = payroll.contracts.on(employee.id, to);
    if (contract?.kind === 'hourly') {
      const worked = payroll.timesheets.between(employee.id, from, to).reduce((total, entry) => total + entry.hours, 0);
      earned = Math.floor(worked / policy.hoursWorkedPerHour);
    } else if (contract?.kind === 'salaried') {
      const months = Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
      earned = months * policy.salariedHoursPerMonth;
    }
  }
  earned = Math.min(earned, policy.yearlyCap);
  const used = payroll.leave.days(employee.id, 'sick', `${year}-01-01`, asOf, (start, end) => workingDays(payroll.company, start, end)) * policy.hoursPerDay;
  return { earned, used, left: earned - used };
}
