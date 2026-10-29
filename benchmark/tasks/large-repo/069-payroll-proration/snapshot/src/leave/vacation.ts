import { periodsBetween } from '../calendar/periods.js';
import { workingDays } from '../calendar/holidays.js';
import { periodsPerYear } from '../model/company.js';
import { employedWithin } from '../model/employee.js';
import type { Payroll } from '../payroll.js';
import { minDate } from '../util/dates.js';

export interface VacationBalance {
  readonly accrued: number;
  readonly taken: number;
  readonly unused: number;
}

const round2 = (value: number) => Math.round(value * 100 + 1e-9) / 100;

/**
 * Vacation earned and taken up to a date. Every pay period the employee is employed in, up to the one
 * containing `asOf`, earns `vacationDaysPerYear / periods per year` days (2 decimals); taken days are the
 * working days of vacation leave on or before `asOf`.
 */
export function vacationBalance(payroll: Payroll, employeeId: string, asOf: string): VacationBalance {
  const employee = payroll.employee(employeeId);
  const perPeriod = round2(employee.vacationDaysPerYear / periodsPerYear(payroll.company));
  const last = minDate(asOf, employee.terminatedOn ?? asOf);
  let accrued = 0;
  if (last >= employee.hiredOn) {
    for (const period of periodsBetween(payroll.company, employee.hiredOn, last)) {
      if (employedWithin(employee, period.start, period.end) !== null) {
        accrued = round2(accrued + perPeriod);
      }
    }
  }
  const taken = payroll.leave.days(employee.id, 'vacation', employee.hiredOn, asOf, (from, to) => workingDays(payroll.company, from, to));
  return { accrued, taken, unused: round2(accrued - taken) };
}

/** The daily rate vacation is paid out at: an annual salary over 260 working days. */
export function dailyRate(annualSalary: number): number {
  return annualSalary / 260;
}
