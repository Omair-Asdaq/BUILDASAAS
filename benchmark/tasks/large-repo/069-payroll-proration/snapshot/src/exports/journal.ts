import type { Payroll } from '../payroll.js';
import { sum } from '../util/money.js';

export interface JournalLine {
  readonly account: string;
  readonly costCenter: string;
  readonly debit: number;
  readonly credit: number;
  readonly memo: string;
}

export const ACCOUNTS = {
  wages: '6000',
  incomeTax: '2100',
  socialSecurity: '2110',
  deductions: '2200',
  netPay: '2300',
} as const;

/**
 * A run's journal, per cost center: wages expense debited with gross pay; income tax, social security,
 * each deduction code and net pay credited. Debits equal credits in every cost center.
 */
export function journal(payroll: Payroll, runId: string): JournalLine[] {
  const run = payroll.runs.get(runId);
  const byCenter = new Map<string, typeof run.payslips>();
  for (const slip of run.payslips) {
    const center = payroll.employee(slip.employee).costCenter;
    byCenter.set(center, [...(byCenter.get(center) ?? []), slip]);
  }
  const out: JournalLine[] = [];
  for (const center of [...byCenter.keys()].sort()) {
    const slips = byCenter.get(center) ?? [];
    const memo = `payroll ${run.period}`;
    out.push({ account: ACCOUNTS.wages, costCenter: center, debit: sum(slips.map((slip) => slip.gross)), credit: 0, memo });
    out.push({ account: ACCOUNTS.incomeTax, costCenter: center, debit: 0, credit: sum(slips.map((slip) => slip.tax)), memo });
    out.push({ account: ACCOUNTS.socialSecurity, costCenter: center, debit: 0, credit: sum(slips.map((slip) => slip.social)), memo });
    const codes = new Map<string, number>();
    for (const slip of slips) {
      for (const line of slip.lines.filter((candidate) => candidate.kind === 'pretax' || candidate.kind === 'posttax')) {
        codes.set(line.code, (codes.get(line.code) ?? 0) + line.amount);
      }
    }
    for (const [code, amount] of [...codes].sort(([a], [b]) => (a < b ? -1 : 1))) {
      out.push({ account: `${ACCOUNTS.deductions}-${code}`, costCenter: center, debit: 0, credit: amount, memo });
    }
    out.push({ account: ACCOUNTS.netPay, costCenter: center, debit: 0, credit: sum(slips.map((slip) => slip.net)), memo });
  }
  return out.filter((line) => line.debit !== 0 || line.credit !== 0);
}

/** Whether every cost center's debits equal its credits. */
export function isBalanced(lines: readonly JournalLine[]): boolean {
  const centers = new Map<string, number>();
  for (const line of lines) {
    centers.set(line.costCenter, (centers.get(line.costCenter) ?? 0) + line.debit - line.credit);
  }
  return [...centers.values()].every((balance) => balance === 0);
}
