import type { PayPeriod } from '../calendar/periods.js';
import { periodsPerYear } from '../model/company.js';
import { periodicAmount } from '../model/contract.js';
import type { Employee } from '../model/employee.js';
import type { Payroll } from '../payroll.js';
import { addDays } from '../util/dates.js';
import { roundHalfUp } from '../util/money.js';
import { paidUnits, unitsBetween } from './proration.js';

export interface SalaryLine {
  readonly code: 'SALARY';
  readonly label: string;
  readonly amount: number;
}

export interface SalarySegment {
  readonly from: string;
  readonly to: string;
  readonly annualSalary: number;
  /** The segment's units by the company's basis, less unpaid leave. */
  readonly units: number;
  /** The whole period's units. */
  readonly periodUnits: number;
  readonly amount: number;
}

/**
 * A salaried employee's pay for a period in segments: the days employed, cut where a contract takes
 * effect, each paying its contract's periodic amount times its share of the period, rounded half up. Days
 * without a salaried contract belong to no segment, and there are none unless the contract on the last day
 * employed is salaried.
 */
export function salarySegments(payroll: Payroll, employee: Employee, period: PayPeriod, employed: { from: string; to: string }): SalarySegment[] {
  const last = payroll.contracts.on(employee.id, employed.to);
  if (last === null || last.kind !== 'salaried') {
    return [];
  }
  const starts = [
    employed.from,
    ...payroll.contracts
      .of(employee.id)
      .map((contract) => contract.effective)
      .filter((effective) => effective > employed.from && effective <= employed.to),
  ];
  const periodUnits = unitsBetween(payroll, period.start, period.end);
  const perYear = periodsPerYear(payroll.company);
  const segments: SalarySegment[] = [];
  starts.forEach((from, index) => {
    const next = starts[index + 1];
    const to = next === undefined ? employed.to : addDays(next, -1);
    const contract = payroll.contracts.on(employee.id, from);
    if (contract === null || contract.kind !== 'salaried') {
      return;
    }
    const units = paidUnits(payroll, employee.id, from, to);
    const amount = periodUnits === 0 ? 0 : roundHalfUp((periodicAmount(contract.annualSalary, perYear) * units) / periodUnits);
    segments.push({ from, to, annualSalary: contract.annualSalary, units, periodUnits, amount });
  });
  return segments;
}

/** A `SALARY` line for every segment that pays something. */
export function salaryLines(payroll: Payroll, employee: Employee, period: PayPeriod, employed: { from: string; to: string }): SalaryLine[] {
  return salarySegments(payroll, employee, period, employed)
    .filter((segment) => segment.amount !== 0)
    .map((segment) => ({
      code: 'SALARY',
      label: segment.from === period.start && segment.to === period.end ? 'Salary' : `Salary ${segment.from}..${segment.to}`,
      amount: segment.amount,
    }));
}

/** What a period's salary segments add up to, for an employee employed in it. */
export function salaryFor(payroll: Payroll, employee: Employee, period: PayPeriod, employed: { from: string; to: string }): number {
  return salarySegments(payroll, employee, period, employed).reduce((total, segment) => total + segment.amount, 0);
}
