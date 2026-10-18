import type { PayPeriod } from '../calendar/periods.js';
import { periodsPerYear } from '../model/company.js';
import { periodicAmount } from '../model/contract.js';
import type { Employee } from '../model/employee.js';
import type { Payroll } from '../payroll.js';

export interface SalaryLine {
  readonly code: 'SALARY';
  readonly label: string;
  readonly amount: number;
}

/**
 * A salaried employee's pay for a period: the periodic amount of the contract in effect on the last day
 * they are employed in the period.
 */
export function salaryLines(payroll: Payroll, employee: Employee, period: PayPeriod, employed: { from: string; to: string }): SalaryLine[] {
  const contract = payroll.contracts.on(employee.id, employed.to);
  if (contract === null || contract.kind !== 'salaried') {
    return [];
  }
  return [{ code: 'SALARY', label: 'Salary', amount: periodicAmount(contract.annualSalary, periodsPerYear(payroll.company)) }];
}

/** What a period's salary lines add up to, for an employee employed in it. */
export function salaryFor(payroll: Payroll, employee: Employee, period: PayPeriod, employed: { from: string; to: string }): number {
  return salaryLines(payroll, employee, period, employed).reduce((total, line) => total + line.amount, 0);
}
