import { PayError } from '../errors.js';
import type { Payroll } from '../payroll.js';
import { computePayslip } from './payslip.js';
import type { Payslip } from './payslip.js';

export type RunStatus = 'draft' | 'approved' | 'paid';

export interface PayRun {
  readonly id: string;
  readonly period: string;
  status: RunStatus;
  payslips: Payslip[];
}

/** Pay runs by id (`RUN-1`, `RUN-2`, ...). */
export class RunBook {
  private readonly runs = new Map<string, PayRun>();
  private counter = 0;

  create(period: string, payslips: Payslip[]): PayRun {
    this.counter += 1;
    const run: PayRun = { id: `RUN-${this.counter}`, period, status: 'draft', payslips };
    this.runs.set(run.id, run);
    return run;
  }

  /** Puts back a saved run, keeping its id; later runs number after it. */
  restore(run: PayRun): PayRun {
    if (this.runs.has(run.id)) {
      throw new PayError('duplicate', `run ${run.id} exists`);
    }
    const number = Number(/^RUN-(\d+)$/.exec(run.id)?.[1] ?? Number.NaN);
    if (!Number.isInteger(number)) {
      throw new PayError('invalid_input', `'${run.id}' is not a run id`);
    }
    this.counter = Math.max(this.counter, number);
    this.runs.set(run.id, run);
    return run;
  }

  get(id: string): PayRun {
    const run = this.runs.get(id);
    if (run === undefined) {
      throw new PayError('unknown_run', `no pay run ${id}`);
    }
    return run;
  }

  remove(id: string): void {
    this.runs.delete(id);
  }

  all(): PayRun[] {
    return [...this.runs.values()];
  }

  forPeriod(period: string): PayRun[] {
    return this.all().filter((run) => run.period === period);
  }

  /** Approved and paid runs, by period. */
  settled(): PayRun[] {
    return this.all()
      .filter((run) => run.status !== 'draft')
      .sort((a, b) => (a.period < b.period ? -1 : a.period > b.period ? 1 : 0));
  }
}

/** Computes a period's payslips as a draft run, replacing any earlier draft for the period. */
export function createRun(payroll: Payroll, periodId: string): PayRun {
  const period = payroll.period(periodId);
  if (payroll.runs.forPeriod(period.id).some((run) => run.status !== 'draft')) {
    throw new PayError('invalid_state', `period ${period.id} has an approved run`);
  }
  for (const run of payroll.runs.forPeriod(period.id)) {
    payroll.runs.remove(run.id);
  }
  const payslips = payroll
    .employedIn(period)
    .map((employee) => computePayslip(payroll, employee.id, period.id))
    .filter((slip): slip is Payslip => slip !== null);
  return payroll.runs.create(period.id, payslips);
}

/** Approves a draft run: its payslips count towards the year to date and repay loans. */
export function approveRun(payroll: Payroll, runId: string): PayRun {
  const run = payroll.runs.get(runId);
  if (run.status !== 'draft') {
    throw new PayError('invalid_state', `run ${run.id} is ${run.status}`);
  }
  const year = payroll.period(run.period).year;
  for (const slip of run.payslips) {
    payroll.ytd.add(slip.employee, year, slip);
    for (const line of slip.lines) {
      if (line.code === 'LOAN' && line.ref !== undefined) {
        payroll.plans.loan(line.ref).repaid += line.amount;
      }
    }
  }
  run.status = 'approved';
  return run;
}

export function markPaid(payroll: Payroll, runId: string): PayRun {
  const run = payroll.runs.get(runId);
  if (run.status !== 'approved') {
    throw new PayError('invalid_state', `run ${run.id} is ${run.status}; approve it first`);
  }
  run.status = 'paid';
  return run;
}

/** An employee's payslip in a run. */
export function payslipIn(payroll: Payroll, runId: string, employee: string): Payslip {
  const slip = payroll.runs.get(runId).payslips.find((candidate) => candidate.employee === employee);
  if (slip === undefined) {
    throw new PayError('unknown_employee', `${employee} has no payslip in ${runId}`);
  }
  return slip;
}
