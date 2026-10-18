import { periodContaining } from '../calendar/periods.js';
import { vacationBalance } from '../leave/vacation.js';
import type { VacationBalance } from '../leave/vacation.js';
import type { Contract } from '../model/contract.js';
import { isEmployedOn } from '../model/employee.js';
import type { Employee } from '../model/employee.js';
import type { Payslip } from '../pay/payslip.js';
import type { Totals } from '../pay/ytd.js';
import type { Payroll } from '../payroll.js';

export interface EmployeeSummary {
  readonly employee: Employee;
  readonly employed: boolean;
  readonly contract: Contract | null;
  readonly vacation: VacationBalance;
  readonly ytd: Totals;
  /** The employee's payslips in settled runs, by period. */
  readonly payslips: readonly Payslip[];
}

/** An employee as of a date: contract, vacation, year-to-date totals and settled payslips. */
export function employeeSummary(payroll: Payroll, id: string, asOf: string): EmployeeSummary {
  const employee = payroll.employee(id);
  return {
    employee,
    employed: isEmployedOn(employee, asOf),
    contract: payroll.contracts.on(id, asOf),
    vacation: vacationBalance(payroll, id, asOf),
    ytd: payroll.ytd.get(id, periodContaining(payroll.company, asOf).year),
    payslips: payroll.runs
      .settled()
      .flatMap((run) => run.payslips.filter((slip) => slip.employee === id))
      .filter((slip) => slip.period <= periodContaining(payroll.company, asOf).id),
  };
}

export interface RunSummary {
  readonly id: string;
  readonly period: string;
  readonly status: string;
  readonly employees: number;
  readonly gross: number;
  readonly tax: number;
  readonly social: number;
  readonly net: number;
}

/** Every run, by period then id, with its totals. */
export function runSummaries(payroll: Payroll): RunSummary[] {
  return payroll.runs
    .all()
    .sort((a, b) => (a.period < b.period ? -1 : a.period > b.period ? 1 : Number(a.id.slice(4)) - Number(b.id.slice(4))))
    .map((run) => ({
      id: run.id,
      period: run.period,
      status: run.status,
      employees: run.payslips.length,
      gross: run.payslips.reduce((total, slip) => total + slip.gross, 0),
      tax: run.payslips.reduce((total, slip) => total + slip.tax, 0),
      social: run.payslips.reduce((total, slip) => total + slip.social, 0),
      net: run.payslips.reduce((total, slip) => total + slip.net, 0),
    }));
}

/** Periods of a year without a settled run, up to the one containing `asOf`. */
export function unpaidPeriods(payroll: Payroll, year: number, asOf: string): string[] {
  const settled = new Set(payroll.runs.settled().map((run) => run.period));
  return payroll
    .periods(year)
    .filter((period) => period.start <= asOf && !settled.has(period.id))
    .map((period) => period.id);
}
