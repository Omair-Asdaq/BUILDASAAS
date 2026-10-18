import { PayError } from '../errors.js';
import { checkDate, compareDates, overlap } from '../util/dates.js';

export interface Employee {
  readonly id: string;
  readonly name: string;
  readonly hiredOn: string;
  terminatedOn: string | null;
  readonly costCenter: string;
  readonly vacationDaysPerYear: number;
  readonly iban: string | null;
}

export interface EmployeeInput {
  id: string;
  name?: string;
  hiredOn: string;
  terminatedOn?: string | null;
  costCenter?: string;
  vacationDaysPerYear?: number;
  iban?: string | null;
}

export function checkEmployee(input: EmployeeInput): Employee {
  if (!/^[A-Z0-9][A-Z0-9-]{1,15}$/.test(input.id)) {
    throw new PayError('invalid_input', `'${input.id}' is not an employee id`);
  }
  const hiredOn = checkDate(input.hiredOn);
  const terminatedOn = input.terminatedOn === undefined || input.terminatedOn === null ? null : checkDate(input.terminatedOn);
  if (terminatedOn !== null && compareDates(terminatedOn, hiredOn) < 0) {
    throw new PayError('invalid_input', `${input.id} leaves before joining`);
  }
  const vacation = input.vacationDaysPerYear ?? 20;
  if (vacation < 0 || vacation > 60) {
    throw new PayError('invalid_input', `${input.id}: vacation days per year are 0 to 60`);
  }
  return { id: input.id, name: input.name ?? input.id, hiredOn, terminatedOn, costCenter: input.costCenter ?? 'GENERAL', vacationDaysPerYear: vacation, iban: input.iban ?? null };
}

export function isEmployedOn(employee: Employee, date: string): boolean {
  return compareDates(date, employee.hiredOn) >= 0 && (employee.terminatedOn === null || compareDates(date, employee.terminatedOn) <= 0);
}

/** The days of a range the employee is employed, or null. */
export function employedWithin(employee: Employee, from: string, to: string): { from: string; to: string } | null {
  return overlap(employee.hiredOn, employee.terminatedOn ?? '9999-12-31', from, to);
}
