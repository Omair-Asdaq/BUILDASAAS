import { periodsBetween } from '../calendar/periods.js';
import type { PayPeriod } from '../calendar/periods.js';
import { workingDays } from '../calendar/holidays.js';
import { periodsPerYear } from '../model/company.js';
import type { Employee } from '../model/employee.js';
import type { PayLine } from '../pay/payslip.js';
import { employedShare } from '../pay/proration.js';
import type { Payroll } from '../payroll.js';
import { minDate } from '../util/dates.js';
import { roundHalfUp } from '../util/money.js';

export interface VacationBalance {
  readonly accrued: number;
  readonly taken: number;
  readonly unused: number;
}

const round2 = (value: number) => Math.round(value * 100 + 1e-9) / 100;

/**
 * Vacation earned and taken up to a date. Every pay period up to the one containing `asOf` earns
 * `vacationDaysPerYear / periods per year` days times the employee's employed share of it (2 decimals);
 * taken days are the working days of vacation leave on or before `asOf`.
 */
export function vacationBalance(payroll: Payroll, employeeId: string, asOf: string): VacationBalance {
  const employee = payroll.employee(employeeId);
  const perPeriod = employee.vacationDaysPerYear / periodsPerYear(payroll.company);
  const last = minDate(asOf, employee.terminatedOn ?? asOf);
  let accrued = 0;
  if (last >= employee.hiredOn) {
    for (const period of periodsBetween(payroll.company, employee.hiredOn, last)) {
      accrued = round2(accrued + round2(perPeriod * employedShare(payroll, employee, period)));
    }
  }
  const taken = payroll.leave.days(employee.id, 'vacation', employee.hiredOn, asOf, (from, to) => workingDays(payroll.company, from, to));
  return { accrued, taken, unused: round2(accrued - taken) };
}

/** The daily rate vacation is paid out at: an annual salary over 260 working days. */
export function dailyRate(annualSalary: number): number {
  return annualSalary / 260;
}

/**
 * The `VACATION_PAYOUT` line of a salaried employee's last period: unused days at the daily rate of the
 * contract in effect on the termination date, when any are unused.
 */
export function vacationPayout(payroll: Payroll, employee: Employee, period: PayPeriod): PayLine[] {
  const leaving = employee.terminatedOn;
  if (leaving === null || leaving < period.start || leaving > period.end) {
    return [];
  }
  const contract = payroll.contracts.on(employee.id, leaving);
  if (contract === null || contract.kind !== 'salaried') {
    return [];
  }
  const { unused } = vacationBalance(payroll, employee.id, leaving);
  if (unused <= 0) {
    return [];
  }
  return [{ code: 'VACATION_PAYOUT', label: `Vacation payout ${unused} days`, amount: roundHalfUp(unused * dailyRate(contract.annualSalary)), kind: 'earning' }];
}
