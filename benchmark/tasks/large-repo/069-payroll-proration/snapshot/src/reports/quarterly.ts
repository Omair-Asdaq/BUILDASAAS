import type { Payroll } from '../payroll.js';

export interface QuarterTotals {
  readonly quarter: 1 | 2 | 3 | 4;
  readonly employees: number;
  readonly gross: number;
  readonly taxable: number;
  readonly tax: number;
  readonly social: number;
}

/** A settled run's quarter: by its period's pay date. */
export function quarterOf(payroll: Payroll, periodId: string): 1 | 2 | 3 | 4 {
  const month = Number(payroll.period(periodId).payDate.slice(5, 7));
  return (Math.floor((month - 1) / 3) + 1) as 1 | 2 | 3 | 4;
}

/** Totals of the year's settled runs per quarter, for the quarterly filings; employees counted once a quarter. */
export function quarterlyTotals(payroll: Payroll, year: number): QuarterTotals[] {
  const quarters = ([1, 2, 3, 4] as const).map((quarter) => ({ quarter, people: new Set<string>(), gross: 0, taxable: 0, tax: 0, social: 0 }));
  for (const run of payroll.runs.settled()) {
    if (Number(payroll.period(run.period).payDate.slice(0, 4)) !== year) {
      continue;
    }
    const entry = quarters[quarterOf(payroll, run.period) - 1];
    if (entry === undefined) {
      continue;
    }
    for (const slip of run.payslips) {
      entry.people.add(slip.employee);
      entry.gross += slip.gross;
      entry.taxable += slip.taxable;
      entry.tax += slip.tax;
      entry.social += slip.social;
    }
  }
  return quarters.map(({ quarter, people, gross, taxable, tax, social }) => ({ quarter, employees: people.size, gross, taxable, tax, social }));
}
