import type { Payroll } from '../payroll.js';
import { percentOf, sum } from '../util/money.js';

export interface EmployerCostRates {
  /** Employer social security, percent of the same base as the employee's. */
  readonly socialRate: number;
  /** Employer pension match: percent of gross, matching at most what the employee pays into `pensionCode`. */
  readonly pensionMatch: number;
  readonly pensionCode: string;
}

export interface EmployerCost {
  readonly employee: string;
  readonly gross: number;
  readonly social: number;
  readonly pension: number;
  readonly total: number;
}

/** What each payslip of a run costs the employer on top of gross pay. */
export function employerCosts(payroll: Payroll, runId: string, rates: EmployerCostRates): EmployerCost[] {
  return payroll.runs.get(runId).payslips.map((slip) => {
    const social = percentOf(slip.socialBase, rates.socialRate);
    const employeePension = sum(slip.lines.filter((line) => line.code === rates.pensionCode).map((line) => line.amount));
    const pension = Math.min(percentOf(slip.gross, rates.pensionMatch), employeePension);
    return { employee: slip.employee, gross: slip.gross, social, pension, total: slip.gross + social + pension };
  });
}
