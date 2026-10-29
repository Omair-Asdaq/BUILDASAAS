import { employedWithin } from '../model/employee.js';
import type { Payroll } from '../payroll.js';
import { isValidIban } from '../exports/bank.js';

export type CheckKind = 'no_contract' | 'no_iban' | 'zero_net' | 'no_hours' | 'big_change';

export interface CheckFinding {
  readonly kind: CheckKind;
  readonly employee: string;
  readonly detail: string;
}

/**
 * Checks before approving a run: employees employed without a contract, payslips with no net pay or no
 * valid IBAN, hourly employees with no hours, and gross pay moving more than `threshold` percent from the
 * employee's previous settled run.
 */
export function preApprovalChecks(payroll: Payroll, runId: string, threshold = 25): CheckFinding[] {
  const run = payroll.runs.get(runId);
  const period = payroll.period(run.period);
  const findings: CheckFinding[] = [];
  for (const employee of payroll.employedIn(period)) {
    const employed = employedWithin(employee, period.start, period.end);
    if (employed !== null && payroll.contracts.on(employee.id, employed.to) === null) {
      findings.push({ kind: 'no_contract', employee: employee.id, detail: `no contract in force on ${employed.to}` });
    }
  }
  const previous = payroll.runs.settled().filter((other) => other.period < run.period);
  for (const slip of run.payslips) {
    const employee = payroll.employee(slip.employee);
    if (slip.net <= 0) {
      findings.push({ kind: 'zero_net', employee: employee.id, detail: `net pay ${slip.net}` });
    } else if (employee.iban === null || !isValidIban(employee.iban)) {
      findings.push({ kind: 'no_iban', employee: employee.id, detail: 'no valid IBAN to pay into' });
    }
    if (payroll.contracts.on(employee.id, period.end)?.kind === 'hourly' && !slip.lines.some((line) => line.code === 'REGULAR' || line.code === 'OVERTIME')) {
      findings.push({ kind: 'no_hours', employee: employee.id, detail: 'no hours logged' });
    }
    const last = [...previous].reverse().map((other) => other.payslips.find((candidate) => candidate.employee === employee.id)).find((candidate) => candidate !== undefined);
    if (last !== undefined && last.gross > 0) {
      const change = ((slip.gross - last.gross) / last.gross) * 100;
      if (Math.abs(change) > threshold) {
        findings.push({ kind: 'big_change', employee: employee.id, detail: `gross ${change > 0 ? 'up' : 'down'} ${Math.abs(Math.round(change))}% from ${last.period}` });
      }
    }
  }
  return findings;
}
