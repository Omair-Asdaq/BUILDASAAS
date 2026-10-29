import { PayError } from '../errors.js';
import type { Payroll } from '../payroll.js';
import { allocate } from '../util/money.js';

/** An employee's gross pay split across cost centers by weight (e.g. 60/40). */
export interface CostSplit {
  readonly employee: string;
  readonly shares: Readonly<Record<string, number>>;
}

/**
 * A run's gross pay per cost center, splitting employees with a cost split by their weights (cents
 * distributed so every employee's parts add up to their gross) and the rest to their own cost center.
 */
export function allocateRunCost(payroll: Payroll, runId: string, splits: readonly CostSplit[]): Record<string, number> {
  const byEmployee = new Map<string, CostSplit>();
  for (const split of splits) {
    const weights = Object.values(split.shares);
    if (weights.length === 0 || weights.some((weight) => weight <= 0)) {
      throw new PayError('invalid_input', `${split.employee}'s cost split needs positive weights`);
    }
    if (byEmployee.has(split.employee)) {
      throw new PayError('duplicate', `${split.employee} has two cost splits`);
    }
    byEmployee.set(split.employee, split);
  }
  const out: Record<string, number> = {};
  for (const slip of payroll.runs.get(runId).payslips) {
    const split = byEmployee.get(slip.employee);
    const centers = split === undefined ? [payroll.employee(slip.employee).costCenter] : Object.keys(split.shares).sort();
    const parts = split === undefined ? [slip.gross] : allocate(slip.gross, centers.map((center) => split.shares[center] as number));
    centers.forEach((center, index) => {
      out[center] = (out[center] ?? 0) + (parts[index] ?? 0);
    });
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** A journal or any table of records as CSV with the given columns. */
export function toCsv<T extends object>(rows: readonly T[], columns: readonly (keyof T & string)[]): string {
  const cell = (value: unknown) => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [columns.join(','), ...rows.map((row) => columns.map((column) => cell(row[column])).join(','))].join('\n') + '\n';
}
