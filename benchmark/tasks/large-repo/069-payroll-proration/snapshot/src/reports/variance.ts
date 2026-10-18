import type { Payroll } from '../payroll.js';

export interface VarianceRow {
  readonly employee: string;
  readonly before: number;
  readonly after: number;
  readonly change: number;
  /** The line codes whose amounts differ. */
  readonly codes: readonly string[];
}

/** Gross pay per employee in two runs, and which lines changed, for employees in either. */
export function runVariance(payroll: Payroll, beforeRun: string, afterRun: string): VarianceRow[] {
  const before = payroll.runs.get(beforeRun);
  const after = payroll.runs.get(afterRun);
  const employees = [...new Set([...before.payslips, ...after.payslips].map((slip) => slip.employee))].sort();
  return employees.map((employee) => {
    const a = before.payslips.find((slip) => slip.employee === employee);
    const b = after.payslips.find((slip) => slip.employee === employee);
    const amounts = (lines: readonly { code: string; amount: number }[] | undefined) => {
      const out = new Map<string, number>();
      for (const line of lines ?? []) {
        out.set(line.code, (out.get(line.code) ?? 0) + line.amount);
      }
      return out;
    };
    const left = amounts(a?.lines);
    const right = amounts(b?.lines);
    const codes = [...new Set([...left.keys(), ...right.keys()])].filter((code) => (left.get(code) ?? 0) !== (right.get(code) ?? 0)).sort();
    return { employee, before: a?.gross ?? 0, after: b?.gross ?? 0, change: (b?.gross ?? 0) - (a?.gross ?? 0), codes };
  });
}
