import type { Payroll } from '../payroll.js';
import { isEmployedOn } from '../model/employee.js';

/** Hours in a full-time year, for turning an annual salary into an hourly rate. */
export const FULL_TIME_HOURS = 2080;

/** An employee's pay per hour on a date, in (fractional) cents, or null without a contract. */
export function effectiveHourlyRate(payroll: Payroll, employee: string, date: string): number | null {
  const contract = payroll.contracts.on(employee, date);
  if (contract === null) {
    return null;
  }
  return contract.kind === 'hourly' ? contract.hourlyRate : contract.annualSalary / FULL_TIME_HOURS;
}

/** Employees employed on a date whose pay per hour is below a minimum wage (cents an hour). */
export function belowMinimumWage(payroll: Payroll, date: string, minimum: number): { employee: string; rate: number; shortfall: number }[] {
  const out: { employee: string; rate: number; shortfall: number }[] = [];
  for (const employee of [...payroll.employees.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (!isEmployedOn(employee, date)) {
      continue;
    }
    const rate = effectiveHourlyRate(payroll, employee.id, date);
    if (rate !== null && rate < minimum) {
      out.push({ employee: employee.id, rate: Math.round(rate), shortfall: Math.round(minimum - rate) });
    }
  }
  return out;
}

/** Each contract change of an employee as a raise in percent (1 decimal), oldest first; null across kinds. */
export function payHistory(payroll: Payroll, employee: string): { effective: string; kind: string; amount: number; change: number | null }[] {
  const contracts = payroll.contracts.of(employee);
  return contracts.map((contract, index) => {
    const amount = contract.kind === 'hourly' ? contract.hourlyRate : contract.annualSalary;
    const previous = contracts[index - 1];
    const before = previous === undefined || previous.kind !== contract.kind ? null : previous.kind === 'hourly' ? previous.hourlyRate : previous.annualSalary;
    return { effective: contract.effective, kind: contract.kind, amount, change: before === null || before === 0 ? null : Math.round(((amount - before) / before) * 1000) / 10 };
  });
}
