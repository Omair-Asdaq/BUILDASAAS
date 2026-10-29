import type { Payroll } from '../payroll.js';
import { emptyTotals } from '../pay/ytd.js';
import type { Totals } from '../pay/ytd.js';

export interface YearEndStatement {
  readonly employee: string;
  readonly name: string;
  readonly year: number;
  readonly gross: number;
  readonly taxable: number;
  readonly tax: number;
  readonly social: number;
  readonly socialBase: number;
  /** Pre-tax deductions by code. */
  readonly pretax: Record<string, number>;
}

/** The year's statement for every employee paid in it, from the year-to-date totals. */
export function yearEndStatements(payroll: Payroll, year: number): YearEndStatement[] {
  return payroll.ytd.employees(year).map((id) => {
    const totals = payroll.ytd.get(id, year);
    const pretaxCodes = new Set(
      payroll.runs
        .settled()
        .flatMap((run) => run.payslips)
        .filter((slip) => slip.employee === id)
        .flatMap((slip) => slip.lines.filter((line) => line.kind === 'pretax').map((line) => line.code)),
    );
    const pretax = Object.fromEntries([...pretaxCodes].sort().map((code) => [code, totals.byCode[code] ?? 0]));
    return { employee: id, name: payroll.employee(id).name, year, gross: totals.gross, taxable: totals.taxable, tax: totals.tax, social: totals.social, socialBase: totals.socialBase, pretax };
  });
}

/**
 * The year-to-date totals recomputed from the settled runs' payslips, and the employees whose stored
 * totals differ from them (which should never happen).
 */
export function reconcileYtd(payroll: Payroll, year: number): { employee: string; field: keyof Omit<Totals, 'byCode'>; stored: number; recomputed: number }[] {
  const recomputed = new Map<string, Totals>();
  for (const run of payroll.runs.settled()) {
    if (payroll.period(run.period).year !== year) {
      continue;
    }
    for (const slip of run.payslips) {
      const totals = recomputed.get(slip.employee) ?? emptyTotals();
      totals.gross += slip.gross;
      totals.pretax += slip.pretax;
      totals.taxable += slip.taxable;
      totals.tax += slip.tax;
      totals.social += slip.social;
      totals.socialBase += slip.socialBase;
      totals.posttax += slip.posttax;
      totals.net += slip.net;
      recomputed.set(slip.employee, totals);
    }
  }
  const fields = ['gross', 'pretax', 'taxable', 'tax', 'social', 'socialBase', 'posttax', 'net'] as const;
  const employees = [...new Set([...recomputed.keys(), ...payroll.ytd.employees(year)])].sort();
  return employees.flatMap((employee) => {
    const stored = payroll.ytd.get(employee, year);
    const again = recomputed.get(employee) ?? emptyTotals();
    return fields.filter((field) => stored[field] !== again[field]).map((field) => ({ employee, field, stored: stored[field], recomputed: again[field] }));
  });
}
