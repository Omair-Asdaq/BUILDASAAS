import { PayError } from '../errors.js';
import type { Payroll } from '../payroll.js';

export interface Department {
  readonly costCenter: string;
  readonly name: string;
  readonly manager: string | null;
  /** Gross pay budgeted per calendar year, by year. */
  readonly budgets: Record<number, number>;
}

/** Cost centers with names, managers and yearly gross pay budgets. */
export class Departments {
  private readonly departments = new Map<string, Department>();

  constructor(private readonly payroll: Payroll) {}

  add(input: { costCenter: string; name?: string; manager?: string | null }): Department {
    if (!/^[A-Z][A-Z0-9-]{1,15}$/.test(input.costCenter)) {
      throw new PayError('invalid_input', `'${input.costCenter}' is not a cost center`);
    }
    if (this.departments.has(input.costCenter)) {
      throw new PayError('duplicate', `cost center ${input.costCenter} exists`);
    }
    if (input.manager !== undefined && input.manager !== null) {
      this.payroll.employee(input.manager);
    }
    const department: Department = { costCenter: input.costCenter, name: input.name ?? input.costCenter, manager: input.manager ?? null, budgets: {} };
    this.departments.set(department.costCenter, department);
    return department;
  }

  get(costCenter: string): Department {
    const department = this.departments.get(costCenter);
    if (department === undefined) {
      throw new PayError('invalid_input', `no cost center ${costCenter}`);
    }
    return department;
  }

  setBudget(costCenter: string, year: number, gross: number): void {
    if (!Number.isInteger(gross) || gross < 0) {
      throw new PayError('invalid_amount', 'a budget is a whole number of cents');
    }
    this.get(costCenter).budgets[year] = gross;
  }

  /** Employees whose cost center has no department. */
  unassigned(): string[] {
    return [...this.payroll.employees.values()].filter((employee) => !this.departments.has(employee.costCenter)).map((employee) => employee.id).sort();
  }

  /**
   * Budget against gross pay in the year's settled runs, per department (and `?` for cost centers with
   * none), with the share of the budget used in whole percent (null without a budget).
   */
  budgetReport(year: number): { costCenter: string; budget: number | null; actual: number; used: number | null }[] {
    const actual = new Map<string, number>();
    for (const run of this.payroll.runs.settled()) {
      if (this.payroll.period(run.period).year !== year) {
        continue;
      }
      for (const slip of run.payslips) {
        const center = this.payroll.employee(slip.employee).costCenter;
        const key = this.departments.has(center) ? center : '?';
        actual.set(key, (actual.get(key) ?? 0) + slip.gross);
      }
    }
    const centers = [...new Set([...this.departments.keys(), ...actual.keys()])].sort();
    return centers.map((costCenter) => {
      const budget = this.departments.get(costCenter)?.budgets[year] ?? null;
      const spent = actual.get(costCenter) ?? 0;
      return { costCenter, budget, actual: spent, used: budget === null || budget === 0 ? null : Math.round((spent / budget) * 100) };
    });
  }
}
