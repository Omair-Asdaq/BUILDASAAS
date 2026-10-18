import { PayError } from './errors.js';
import { periodById, periodsOf } from './calendar/periods.js';
import type { PayPeriod } from './calendar/periods.js';
import { LeaveBook } from './leave/leave.js';
import type { LeaveRecord } from './leave/leave.js';
import { checkCompany } from './model/company.js';
import type { Company, CompanyInput } from './model/company.js';
import { checkContract, Contracts } from './model/contract.js';
import type { Contract, ContractInput } from './model/contract.js';
import { checkEmployee, employedWithin, isEmployedOn } from './model/employee.js';
import type { Employee, EmployeeInput } from './model/employee.js';
import { Plans } from './pay/plans.js';
import { RunBook } from './pay/runs.js';
import { YearToDate } from './pay/ytd.js';
import { Timesheets } from './time/timesheets.js';
import type { TimeEntry } from './time/timesheets.js';
import { checkDate, compareDates } from './util/dates.js';

/** A company's payroll: its people, their contracts, time and leave, pay plans, runs and year-to-date totals. */
export class Payroll {
  readonly company: Company;
  readonly employees = new Map<string, Employee>();
  readonly contracts = new Contracts();
  readonly timesheets = new Timesheets();
  readonly leave = new LeaveBook();
  readonly plans = new Plans();
  readonly runs = new RunBook();
  readonly ytd = new YearToDate();

  constructor(company: CompanyInput) {
    this.company = checkCompany(company);
  }

  hire(input: EmployeeInput): Employee {
    const employee = checkEmployee(input);
    if (this.employees.has(employee.id)) {
      throw new PayError('duplicate', `employee ${employee.id} exists`);
    }
    this.employees.set(employee.id, employee);
    return employee;
  }

  /** Records the last day an employee works. */
  terminate(id: string, date: string): Employee {
    const employee = this.employee(id);
    const day = checkDate(date);
    if (compareDates(day, employee.hiredOn) < 0) {
      throw new PayError('invalid_input', `${id} cannot leave before joining on ${employee.hiredOn}`);
    }
    employee.terminatedOn = day;
    return employee;
  }

  employee(id: string): Employee {
    const employee = this.employees.get(id);
    if (employee === undefined) {
      throw new PayError('unknown_employee', `no employee ${id}`);
    }
    return employee;
  }

  addContract(input: ContractInput): Contract {
    this.employee(input.employee);
    const contract = checkContract(input);
    this.contracts.add(contract);
    return contract;
  }

  logTime(input: { employee: string; date: string; hours: number; kind?: 'regular' | 'overtime' }): TimeEntry {
    const employee = this.employee(input.employee);
    if (!isEmployedOn(employee, input.date)) {
      throw new PayError('invalid_input', `${employee.id} is not employed on ${input.date}`);
    }
    return this.timesheets.add(input);
  }

  addLeave(input: LeaveRecord): LeaveRecord {
    this.employee(input.employee);
    return this.leave.add(input);
  }

  period(id: string): PayPeriod {
    return periodById(this.company, id);
  }

  periods(year: number): PayPeriod[] {
    return periodsOf(this.company, year);
  }

  /** Employees employed on some day of a period, by id. */
  employedIn(period: PayPeriod): Employee[] {
    return [...this.employees.values()].filter((employee) => employedWithin(employee, period.start, period.end) !== null).sort((a, b) => (a.id < b.id ? -1 : 1));
  }
}
