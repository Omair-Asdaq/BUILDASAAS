import { Payroll } from '../payroll.js';
import type { CompanyInput } from '../model/company.js';
import type { Employee } from '../model/employee.js';
import { approveRun, createRun } from '../pay/runs.js';
import type { PayRun } from '../pay/runs.js';
import type { Payslip } from '../pay/payslip.js';

/** Brackets on annual taxable pay: 0% to 12,000.00, 20% to 50,000.00, 40% above. */
export const BRACKETS = [
  { upTo: 1_200_000, rate: 0 },
  { upTo: 5_000_000, rate: 20 },
  { upTo: null, rate: 40 },
];

export const HOLIDAYS_2026 = ['2026-01-01', '2026-04-03', '2026-05-25', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25'];

/** A monthly company with brackets, 6% social security up to 100,000.00 a year and the 2026 holidays. */
export function monthlyPayroll(overrides: Partial<CompanyInput> = {}): Payroll {
  return new Payroll({ code: 'ACME', name: 'Acme Ltd', schedule: 'monthly', brackets: BRACKETS, socialRate: 6, socialCap: 10_000_000, holidays: HOLIDAYS_2026, ...overrides });
}

/** A company without tax or social security, so gross and net are easy to read. */
export function plainPayroll(overrides: Partial<CompanyInput> = {}): Payroll {
  return new Payroll({ code: 'PLAIN', schedule: 'monthly', ...overrides });
}

/** Hires a salaried employee with a contract from the hire date. */
export function hireSalaried(payroll: Payroll, id: string, hiredOn: string, annualSalary: number, extra: { costCenter?: string; iban?: string; vacationDaysPerYear?: number } = {}): Employee {
  const employee = payroll.hire({ id, name: `Employee ${id}`, hiredOn, costCenter: extra.costCenter, iban: extra.iban ?? null, vacationDaysPerYear: extra.vacationDaysPerYear });
  payroll.addContract({ employee: id, effective: hiredOn, kind: 'salaried', annualSalary });
  return employee;
}

/** Hires an hourly employee with a contract from the hire date. */
export function hireHourly(payroll: Payroll, id: string, hiredOn: string, hourlyRate: number, extra: { costCenter?: string; iban?: string } = {}): Employee {
  const employee = payroll.hire({ id, name: `Employee ${id}`, hiredOn, costCenter: extra.costCenter, iban: extra.iban ?? null });
  payroll.addContract({ employee: id, effective: hiredOn, kind: 'hourly', hourlyRate });
  return employee;
}

/** Logs `hours` on every Monday-to-Friday day from `from` to `to`. */
export function logWeekdays(payroll: Payroll, employee: string, from: string, to: string, hours: number): void {
  for (let day = new Date(`${from}T00:00:00Z`); day.toISOString().slice(0, 10) <= to; day.setUTCDate(day.getUTCDate() + 1)) {
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) {
      payroll.logTime({ employee, date: day.toISOString().slice(0, 10), hours });
    }
  }
}

/** Valid IBANs for tests. */
export const IBANS = ['GB82WEST12345698765432', 'DE89370400440532013000', 'FR1420041010050500013M02606', 'NL91ABNA0417164300'];

/** A biweekly company paying 5 days after each period, periods from Monday 2025-12-29. */
export function biweeklyPayroll(overrides: Partial<CompanyInput> = {}): Payroll {
  return new Payroll({ code: 'BIWK', schedule: 'biweekly', anchor: '2025-12-29', payLagDays: 5, ...overrides });
}

/** A weekly company paying 3 days after each period. */
export function weeklyPayroll(overrides: Partial<CompanyInput> = {}): Payroll {
  return new Payroll({ code: 'WEEK', schedule: 'weekly', anchor: '2025-12-29', payLagDays: 3, ...overrides });
}

/** Creates and approves the period's run. */
export function runAndApprove(payroll: Payroll, periodId: string): PayRun {
  return approveRun(payroll, createRun(payroll, periodId).id);
}

/** What a payslip's lines with a code add up to (0 without any). */
export function lineAmount(slip: Payslip | null | undefined, code: string): number {
  return (slip?.lines ?? []).filter((line) => line.code === code).reduce((total, line) => total + line.amount, 0);
}

/** A payslip's lines with a code, in order. */
export function linesOf(slip: Payslip | null | undefined, code: string): Payslip['lines'][number][] {
  return (slip?.lines ?? []).filter((line) => line.code === code);
}

/**
 * A small company: two salaried employees in OPS and SALES with IBANs, an hourly one in OPS, a pre-tax
 * pension of 5% and a fixed post-tax union fee for the first, and a loan for the second.
 */
export function smallCompany(overrides: Partial<CompanyInput> = {}): Payroll {
  const payroll = monthlyPayroll(overrides);
  hireSalaried(payroll, 'E1', '2025-06-01', 6_000_000, { costCenter: 'OPS', iban: IBANS[0] });
  hireSalaried(payroll, 'E2', '2025-09-15', 4_800_000, { costCenter: 'SALES', iban: IBANS[1] });
  hireHourly(payroll, 'H1', '2025-11-03', 2_500, { costCenter: 'OPS', iban: IBANS[2] });
  payroll.plans.addDeduction({ employee: 'E1', code: 'PENSION', kind: 'percent', amount: 5, pretax: true });
  payroll.plans.addDeduction({ employee: 'E1', code: 'UNION', kind: 'fixed', amount: 2_500, pretax: false });
  payroll.plans.addLoan({ id: 'L1', employee: 'E2', principal: 50_000, installment: 20_000, startPeriod: '2026-01' });
  return payroll;
}
