import type { PayPeriod } from '../calendar/periods.js';
import { employedWithin } from '../model/employee.js';
import type { Employee } from '../model/employee.js';
import type { Payroll } from '../payroll.js';
import type { PayLine } from './payslip.js';
import { salaryFor } from './salary.js';

/** Salary settled runs paid an employee for a period: its `SALARY` lines and the `RETRO` lines correcting it. */
export function salaryPaid(payroll: Payroll, employee: string, periodId: string): number {
  let paid = 0;
  for (const run of payroll.runs.settled()) {
    for (const slip of run.payslips) {
      if (slip.employee !== employee) {
        continue;
      }
      for (const line of slip.lines) {
        if ((line.code === 'SALARY' && slip.period === periodId) || (line.code === 'RETRO' && line.ref === periodId)) {
          paid += line.amount;
        }
      }
    }
  }
  return paid;
}

/**
 * `RETRO` lines for an employee's payslip in a period: for every earlier period with a settled run, oldest
 * first, the salary due for it now less what was paid for it, when they differ.
 */
export function retroLines(payroll: Payroll, employee: Employee, period: PayPeriod): PayLine[] {
  const earlierPeriods = [...new Set(payroll.runs.settled().map((run) => run.period))].filter((id) => id < period.id);
  const lines: PayLine[] = [];
  for (const id of earlierPeriods) {
    const earlier = payroll.period(id);
    const employed = employedWithin(employee, earlier.start, earlier.end);
    const due = employed === null ? 0 : salaryFor(payroll, employee, earlier, employed);
    const difference = due - salaryPaid(payroll, employee.id, id);
    if (difference !== 0) {
      lines.push({ code: 'RETRO', label: `Retro pay ${earlier.start}..${earlier.end}`, amount: difference, kind: 'earning', ref: id });
    }
  }
  return lines;
}
