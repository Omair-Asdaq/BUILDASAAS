import { PayError } from '../errors.js';
import { checkDate, compareDates } from '../util/dates.js';

export type Contract =
  | { readonly employee: string; readonly effective: string; readonly kind: 'salaried'; readonly annualSalary: number }
  | { readonly employee: string; readonly effective: string; readonly kind: 'hourly'; readonly hourlyRate: number; readonly hoursPerWeek: number };

export type ContractInput =
  | { employee: string; effective: string; kind: 'salaried'; annualSalary: number }
  | { employee: string; effective: string; kind: 'hourly'; hourlyRate: number; hoursPerWeek?: number };

export function checkContract(input: ContractInput): Contract {
  const effective = checkDate(input.effective);
  if (input.kind === 'salaried') {
    if (!Number.isInteger(input.annualSalary) || input.annualSalary < 0) {
      throw new PayError('invalid_amount', 'an annual salary is a whole number of cents');
    }
    return { employee: input.employee, effective, kind: 'salaried', annualSalary: input.annualSalary };
  }
  if (input.kind === 'hourly') {
    if (!Number.isInteger(input.hourlyRate) || input.hourlyRate < 0) {
      throw new PayError('invalid_amount', 'an hourly rate is a whole number of cents');
    }
    return { employee: input.employee, effective, kind: 'hourly', hourlyRate: input.hourlyRate, hoursPerWeek: input.hoursPerWeek ?? 40 };
  }
  throw new PayError('invalid_input', 'a contract is salaried or hourly');
}

/** An employee's contracts, oldest first; one per effective date (a later entry replaces an earlier one). */
export class Contracts {
  private readonly byEmployee = new Map<string, Contract[]>();

  add(contract: Contract): void {
    const list = (this.byEmployee.get(contract.employee) ?? []).filter((existing) => existing.effective !== contract.effective);
    list.push(contract);
    list.sort((a, b) => compareDates(a.effective, b.effective));
    this.byEmployee.set(contract.employee, list);
  }

  of(employee: string): readonly Contract[] {
    return this.byEmployee.get(employee) ?? [];
  }

  /** Removes the contract effective on a date, if there is one. */
  remove(employee: string, effective: string): void {
    this.byEmployee.set(employee, this.of(employee).filter((contract) => contract.effective !== effective));
  }

  /** The contract in effect on a date: the latest effective on or before it. */
  on(employee: string, date: string): Contract | null {
    const list = this.of(employee).filter((contract) => compareDates(contract.effective, date) <= 0);
    return list[list.length - 1] ?? null;
  }
}

/** A contract's pay for one period: the annual salary over the periods in a year, rounded half up. */
export function periodicAmount(annualSalary: number, periodsPerYear: number): number {
  return Math.round(annualSalary / periodsPerYear);
}
