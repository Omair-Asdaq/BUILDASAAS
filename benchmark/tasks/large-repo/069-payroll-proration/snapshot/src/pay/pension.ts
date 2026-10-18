import { PayError } from '../errors.js';
import type { Payroll } from '../payroll.js';
import { percentOf, sum } from '../util/money.js';

export interface PensionScheme {
  readonly code: string;
  /** What the employee pays in, percent of gross. */
  readonly employeeRate: number;
  /** The employer matches the employee's payment up to this percent of gross. */
  readonly matchUpTo: number;
  /** The most the employer pays in for one employee in a year, in cents. */
  readonly yearlyMatchCap: number;
}

/** Enrolls an employee: a pre-tax percentage deduction under the scheme's code. */
export function joinPension(payroll: Payroll, employee: string, scheme: PensionScheme, from: string): void {
  if (scheme.employeeRate <= 0 || scheme.employeeRate > 100 || scheme.matchUpTo < 0) {
    throw new PayError('invalid_input', `pension scheme ${scheme.code} is not valid`);
  }
  payroll.plans.addDeduction({ employee, code: scheme.code, label: `Pension ${scheme.code}`, kind: 'percent', amount: scheme.employeeRate, pretax: true, from });
}

/**
 * The employer's match on each settled payslip of a year, in period order: the employee's payment, at most
 * `matchUpTo` percent of gross, until the yearly cap is reached.
 */
export function employerMatch(payroll: Payroll, employee: string, year: number, scheme: PensionScheme): { period: string; employee: number; employer: number }[] {
  let matched = 0;
  const out: { period: string; employee: number; employer: number }[] = [];
  for (const run of payroll.runs.settled()) {
    if (payroll.period(run.period).year !== year) {
      continue;
    }
    const slip = run.payslips.find((candidate) => candidate.employee === employee);
    if (slip === undefined) {
      continue;
    }
    const paid = sum(slip.lines.filter((line) => line.code === scheme.code).map((line) => line.amount));
    const employer = Math.max(0, Math.min(paid, percentOf(slip.gross, scheme.matchUpTo), scheme.yearlyMatchCap - matched));
    matched += employer;
    out.push({ period: run.period, employee: paid, employer });
  }
  return out;
}
