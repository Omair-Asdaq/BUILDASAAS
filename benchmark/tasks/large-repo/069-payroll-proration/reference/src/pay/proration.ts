import { workingDays } from '../calendar/holidays.js';
import type { PayPeriod } from '../calendar/periods.js';
import { employedWithin } from '../model/employee.js';
import type { Employee } from '../model/employee.js';
import type { Payroll } from '../payroll.js';
import { daysBetween } from '../util/dates.js';

/** Units from `from` to `to` by the company's proration basis: calendar days, or working days. */
export function unitsBetween(payroll: Payroll, from: string, to: string): number {
  if (from > to) {
    return 0;
  }
  return payroll.company.proration === 'working-days' ? workingDays(payroll.company, from, to) : daysBetween(from, to) + 1;
}

/** Units from `from` to `to` an employee is not on unpaid leave. */
export function paidUnits(payroll: Payroll, employee: string, from: string, to: string): number {
  const unpaid = payroll.leave.days(employee, 'unpaid', from, to, (start, end) => unitsBetween(payroll, start, end));
  return unitsBetween(payroll, from, to) - unpaid;
}

/** The employee's employed share of a period: paid units employed over the period's units (0 to 1). */
export function employedShare(payroll: Payroll, employee: Employee, period: PayPeriod): number {
  const employed = employedWithin(employee, period.start, period.end);
  const periodUnits = unitsBetween(payroll, period.start, period.end);
  if (employed === null || periodUnits === 0) {
    return 0;
  }
  return paidUnits(payroll, employee.id, employed.from, employed.to) / periodUnits;
}
