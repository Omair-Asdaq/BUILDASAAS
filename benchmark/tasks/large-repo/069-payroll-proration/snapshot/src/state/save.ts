import { PayError } from '../errors.js';
import type { LeaveRecord } from '../leave/leave.js';
import type { CompanyInput } from '../model/company.js';
import type { Contract } from '../model/contract.js';
import type { Employee } from '../model/employee.js';
import type { Allowance, Bonus, Deduction, Loan } from '../pay/plans.js';
import type { PayRun } from '../pay/runs.js';
import { Payroll } from '../payroll.js';
import type { TimeEntry } from '../time/timesheets.js';

export const STATE_VERSION = 1;

export interface PayrollState {
  readonly version: number;
  readonly company: CompanyInput;
  readonly employees: Employee[];
  readonly contracts: Contract[];
  readonly time: TimeEntry[];
  readonly leave: LeaveRecord[];
  readonly deductions: Deduction[];
  readonly allowances: Allowance[];
  readonly bonuses: Bonus[];
  readonly loans: Loan[];
  readonly runs: PayRun[];
}

/** Everything in a payroll as plain data (a deep copy). */
export function saveState(payroll: Payroll): PayrollState {
  const plans = payroll.plans.all();
  const state: PayrollState = {
    version: STATE_VERSION,
    company: { ...payroll.company, holidays: [...payroll.company.holidays], brackets: [...payroll.company.brackets] },
    employees: [...payroll.employees.values()],
    contracts: [...payroll.employees.keys()].flatMap((id) => payroll.contracts.of(id)),
    time: payroll.timesheets.all(),
    leave: payroll.leave.all(),
    deductions: plans.deductions,
    allowances: plans.allowances,
    bonuses: plans.bonuses,
    loans: plans.loans,
    runs: payroll.runs.all(),
  };
  return JSON.parse(JSON.stringify(state)) as PayrollState;
}

/**
 * A payroll from saved data. Loans come back with their repaid amounts, runs with their ids, and the
 * year-to-date totals are rebuilt from the settled runs.
 */
export function loadState(state: PayrollState): Payroll {
  if (state.version !== STATE_VERSION) {
    throw new PayError('invalid_input', `saved payroll version ${String(state.version)} is not ${STATE_VERSION}`);
  }
  const payroll = new Payroll(state.company);
  for (const employee of state.employees) {
    payroll.hire(employee);
  }
  for (const contract of state.contracts) {
    payroll.addContract(contract);
  }
  for (const entry of state.time) {
    payroll.timesheets.add(entry);
  }
  for (const record of state.leave) {
    payroll.leave.add(record);
  }
  for (const deduction of state.deductions) {
    payroll.plans.addDeduction(deduction);
  }
  for (const allowance of state.allowances) {
    payroll.plans.addAllowance(allowance);
  }
  for (const bonus of state.bonuses) {
    payroll.plans.addBonus(bonus);
  }
  for (const loan of state.loans) {
    payroll.plans.addLoan(loan).repaid = loan.repaid;
  }
  for (const run of state.runs) {
    payroll.runs.restore({ ...run, payslips: run.payslips.map((slip) => ({ ...slip, lines: [...slip.lines] })) });
  }
  for (const run of payroll.runs.settled()) {
    const year = payroll.period(run.period).year;
    for (const slip of run.payslips) {
      payroll.ytd.add(slip.employee, year, slip);
    }
  }
  return payroll;
}
