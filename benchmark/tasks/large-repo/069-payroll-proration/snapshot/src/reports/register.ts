import type { Payroll } from '../payroll.js';
import { formatMoney, sum } from '../util/money.js';
import { periodsBetween } from '../calendar/periods.js';
import { employedWithin, isEmployedOn } from '../model/employee.js';
import { vacationBalance } from '../leave/vacation.js';
import { workingDays } from '../calendar/holidays.js';

/** A table of a run: one row per payslip (gross, deductions, tax, social, net) and a total row. */
export function payrollRegister(payroll: Payroll, runId: string): string {
  const run = payroll.runs.get(runId);
  const rows = run.payslips.map((slip) => [slip.employee, formatMoney(slip.gross), formatMoney(slip.pretax + slip.posttax), formatMoney(slip.tax), formatMoney(slip.social), formatMoney(slip.net)]);
  rows.push(['TOTAL', ...(['gross', 'deductions', 'tax', 'social', 'net'] as const).map((field) => formatMoney(sum(run.payslips.map((slip) => (field === 'deductions' ? slip.pretax + slip.posttax : slip[field])))))]);
  const headers = ['employee', 'gross', 'deductions', 'tax', 'social', 'net'];
  const widths = headers.map((header, column) => Math.max(header.length, ...rows.map((row) => (row[column] ?? '').length)));
  const format = (row: readonly string[]) => row.map((cell, column) => (column === 0 ? cell.padEnd(widths[0] ?? 0) : cell.padStart(widths[column] ?? 0))).join('  ');
  return [format(headers), ...rows.map(format)].join('\n');
}

/** Year-to-date totals per employee. */
export function ytdReport(payroll: Payroll, year: number): { employee: string; gross: number; tax: number; social: number; net: number }[] {
  return payroll.ytd.employees(year).map((employee) => {
    const totals = payroll.ytd.get(employee, year);
    return { employee, gross: totals.gross, tax: totals.tax, social: totals.social, net: totals.net };
  });
}

/** Gross pay and headcount per cost center in a run. */
export function costByCenter(payroll: Payroll, runId: string): { costCenter: string; employees: number; gross: number }[] {
  const out = new Map<string, { employees: number; gross: number }>();
  for (const slip of payroll.runs.get(runId).payslips) {
    const center = payroll.employee(slip.employee).costCenter;
    const entry = out.get(center) ?? { employees: 0, gross: 0 };
    entry.employees += 1;
    entry.gross += slip.gross;
    out.set(center, entry);
  }
  return [...out].sort(([a], [b]) => (a < b ? -1 : 1)).map(([costCenter, entry]) => ({ costCenter, ...entry }));
}

/** Employees employed on a date, per cost center. */
export function headcount(payroll: Payroll, date: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const employee of payroll.employees.values()) {
    if (isEmployedOn(employee, date)) {
      out[employee.costCenter] = (out[employee.costCenter] ?? 0) + 1;
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Vacation balances and sick days taken this year, for everyone employed on the date. */
export function leaveReport(payroll: Payroll, asOf: string): { employee: string; accrued: number; taken: number; unused: number; sickDays: number }[] {
  const yearStart = `${asOf.slice(0, 4)}-01-01`;
  return [...payroll.employees.values()]
    .filter((employee) => isEmployedOn(employee, asOf))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((employee) => ({
      employee: employee.id,
      ...vacationBalance(payroll, employee.id, asOf),
      sickDays: payroll.leave.days(employee.id, 'sick', yearStart, asOf, (from, to) => workingDays(payroll.company, from, to)),
    }));
}

/** How many periods of a year each employee was employed in. */
export function periodsWorked(payroll: Payroll, year: number): Record<string, number> {
  const periods = periodsBetween(payroll.company, `${year}-01-01`, `${year}-12-31`).filter((period) => period.year === year);
  return Object.fromEntries(
    [...payroll.employees.values()]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((employee) => [employee.id, periods.filter((period) => employedWithin(employee, period.start, period.end) !== null).length]),
  );
}
