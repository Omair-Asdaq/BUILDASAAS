import type { Payroll } from '../payroll.js';
import { employedWithin } from '../model/employee.js';
import { sum } from '../util/money.js';
import { earningsFor } from './payslip.js';
import { socialSecurity } from './tax.js';

export interface CostProjection {
  readonly employee: string;
  readonly periods: number;
  readonly gross: number;
  readonly employerSocial: number;
  readonly total: number;
}

/**
 * A year's projected cost per employee: the gross earnings of every period of the year they are employed
 * in (from today's contracts, time and plans; nothing is approved), plus employer social security at
 * `employerSocialRate` percent on the employee's base, which stops at the company's cap.
 */
export function projectYear(payroll: Payroll, year: number, employerSocialRate: number): CostProjection[] {
  const periods = payroll.periods(year);
  return [...payroll.employees.values()]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((employee) => {
      let base = 0;
      let gross = 0;
      let employerSocial = 0;
      let count = 0;
      for (const period of periods) {
        if (employedWithin(employee, period.start, period.end) === null) {
          continue;
        }
        const pay = sum(earningsFor(payroll, employee, period).map((line) => line.amount));
        const social = socialSecurity({ ...payroll.company, socialRate: employerSocialRate }, pay, base);
        base += social.base;
        gross += pay;
        employerSocial += social.amount;
        count += 1;
      }
      return { employee: employee.id, periods: count, gross, employerSocial, total: gross + employerSocial };
    })
    .filter((projection) => projection.periods > 0);
}

/** The year's projected cost if every salaried contract in force at the year's start rose by `percent`. */
export function projectRaise(payroll: Payroll, year: number, percent: number, employerSocialRate: number): { before: number; after: number; change: number } {
  const before = sum(projectYear(payroll, year, employerSocialRate).map((projection) => projection.total));
  const raised: { employee: string; effective: string }[] = [];
  for (const employee of payroll.employees.values()) {
    const contract = payroll.contracts.on(employee.id, `${year}-01-01`);
    if (contract?.kind === 'salaried' && !payroll.contracts.of(employee.id).some((other) => other.effective === `${year}-01-01`)) {
      payroll.contracts.add({ ...contract, effective: `${year}-01-01`, annualSalary: Math.round((contract.annualSalary * (100 + percent)) / 100) });
      raised.push({ employee: employee.id, effective: `${year}-01-01` });
    }
  }
  try {
    const after = sum(projectYear(payroll, year, employerSocialRate).map((projection) => projection.total));
    return { before, after, change: after - before };
  } finally {
    // Only dates with no contract of their own were raised, so removing them restores the history.
    for (const { employee, effective } of raised) {
      payroll.contracts.remove(employee, effective);
    }
  }
}
