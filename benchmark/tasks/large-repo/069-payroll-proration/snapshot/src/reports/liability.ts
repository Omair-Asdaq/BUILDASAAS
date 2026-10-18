import { vacationBalance, dailyRate } from '../leave/vacation.js';
import { isEmployedOn } from '../model/employee.js';
import type { Payroll } from '../payroll.js';
import { roundHalfUp, sum } from '../util/money.js';

/**
 * What the company owes in unused vacation on a date: for each salaried employee employed on it, unused
 * days (never below zero) at the daily rate of their contract that day, rounded half up.
 */
export function vacationLiability(payroll: Payroll, date: string): { rows: { employee: string; unused: number; amount: number }[]; total: number } {
  const rows: { employee: string; unused: number; amount: number }[] = [];
  for (const employee of [...payroll.employees.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const contract = payroll.contracts.on(employee.id, date);
    if (!isEmployedOn(employee, date) || contract?.kind !== 'salaried') {
      continue;
    }
    const unused = Math.max(0, vacationBalance(payroll, employee.id, date).unused);
    rows.push({ employee: employee.id, unused, amount: roundHalfUp(unused * dailyRate(contract.annualSalary)) });
  }
  return { rows, total: sum(rows.map((row) => row.amount)) };
}
