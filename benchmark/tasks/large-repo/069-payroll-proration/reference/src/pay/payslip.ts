import type { PayPeriod } from '../calendar/periods.js';
import { employedWithin } from '../model/employee.js';
import type { Employee } from '../model/employee.js';
import type { Contract } from '../model/contract.js';
import type { Payroll } from '../payroll.js';
import { percentOf, roundHalfUp, sum } from '../util/money.js';
import { vacationPayout } from '../leave/vacation.js';
import type { Deduction } from './plans.js';
import { employedShare } from './proration.js';
import { retroLines } from './retro.js';
import { salaryLines, salarySegments } from './salary.js';
import type { SalarySegment } from './salary.js';
import { incomeTax, socialSecurity } from './tax.js';

export type LineKind = 'earning' | 'pretax' | 'tax' | 'social' | 'posttax';

export interface PayLine {
  readonly code: string;
  readonly label: string;
  readonly amount: number;
  readonly kind: LineKind;
  /** What the line is about: a loan's id, a period's id. */
  readonly ref?: string;
}

export interface Payslip {
  readonly employee: string;
  readonly period: string;
  readonly lines: readonly PayLine[];
  /** A salaried employee's pay for the period, segment by segment. */
  readonly segments: readonly SalarySegment[];
  readonly gross: number;
  readonly pretax: number;
  readonly taxable: number;
  readonly tax: number;
  readonly social: number;
  /** The part of gross pay social security was charged on. */
  readonly socialBase: number;
  readonly posttax: number;
  readonly net: number;
}

export const OVERTIME_FACTOR = 1.5;

function hourlyLines(payroll: Payroll, employee: Employee, contract: Contract & { kind: 'hourly' }, employed: { from: string; to: string }): PayLine[] {
  const hours = payroll.timesheets.hours(employee.id, employed.from, employed.to);
  const lines: PayLine[] = [];
  if (hours.regular > 0) {
    lines.push({ code: 'REGULAR', label: `Regular ${hours.regular} h`, amount: roundHalfUp(hours.regular * contract.hourlyRate), kind: 'earning' });
  }
  if (hours.overtime > 0) {
    lines.push({ code: 'OVERTIME', label: `Overtime ${hours.overtime} h`, amount: roundHalfUp(hours.overtime * contract.hourlyRate * OVERTIME_FACTOR), kind: 'earning' });
  }
  return lines;
}

/**
 * A deduction for a period: a percentage of gross pay, or its fixed amount times the employee's employed
 * share of the period, rounded half up.
 */
export function deductionAmount(deduction: Deduction, gross: number, share = 1): number {
  return deduction.kind === 'percent' ? percentOf(gross, deduction.amount) : roundHalfUp(deduction.amount * share);
}

/** The earnings of an employee for a period, before any deduction. */
export function earningsFor(payroll: Payroll, employee: Employee, period: PayPeriod): PayLine[] {
  const employed = employedWithin(employee, period.start, period.end);
  if (employed === null) {
    return [];
  }
  const contract = payroll.contracts.on(employee.id, employed.to);
  const lines: PayLine[] = [];
  if (contract?.kind === 'salaried') {
    lines.push(...salaryLines(payroll, employee, period, employed).map((line): PayLine => ({ ...line, kind: 'earning' })));
  } else if (contract?.kind === 'hourly') {
    lines.push(...hourlyLines(payroll, employee, contract, employed));
  }
  for (const allowance of payroll.plans.allowancesFor(employee.id, period)) {
    lines.push({ code: allowance.code, label: allowance.label, amount: allowance.amount, kind: 'earning' });
  }
  for (const bonus of payroll.plans.bonusesFor(employee.id, period.id)) {
    lines.push({ code: bonus.code, label: bonus.label, amount: bonus.amount, kind: 'earning' });
  }
  return lines;
}

/**
 * An employee's payslip for a period, or null when they are not employed in it or have no contract for
 * it. Year-to-date social security comes from the approved runs.
 */
export function computePayslip(payroll: Payroll, employeeId: string, periodId: string): Payslip | null {
  const employee = payroll.employee(employeeId);
  const period = payroll.period(periodId);
  const employed = employedWithin(employee, period.start, period.end);
  if (employed === null || payroll.contracts.on(employee.id, employed.to) === null) {
    return null;
  }
  const share = employedShare(payroll, employee, period);
  const segments = salarySegments(payroll, employee, period, employed);
  const earnings = [...earningsFor(payroll, employee, period), ...retroLines(payroll, employee, period), ...vacationPayout(payroll, employee, period)];
  const gross = sum(earnings.map((line) => line.amount));
  const deductions = payroll.plans.deductionsFor(employee.id, period);
  const pretaxLines = deductions.filter((deduction) => deduction.pretax).map((deduction): PayLine => ({ code: deduction.code, label: deduction.label, amount: deductionAmount(deduction, gross, share), kind: 'pretax' }));
  const pretax = sum(pretaxLines.map((line) => line.amount));
  const taxable = gross - pretax;
  const tax = incomeTax(payroll.company, taxable);
  const social = socialSecurity(payroll.company, gross, payroll.ytd.get(employee.id, period.year).socialBase);
  let available = taxable - tax - social.amount;
  const posttaxLines: PayLine[] = [];
  const wanted: PayLine[] = [
    ...deductions.filter((deduction) => !deduction.pretax).map((deduction): PayLine => ({ code: deduction.code, label: deduction.label, amount: deductionAmount(deduction, gross, share), kind: 'posttax' })),
    ...payroll.plans.loansFor(employee.id, period).map((loan): PayLine => ({ code: 'LOAN', label: `Loan ${loan.id}`, amount: Math.min(loan.installment, loan.principal - loan.repaid), kind: 'posttax', ref: loan.id })),
  ];
  for (const line of wanted) {
    const amount = Math.max(0, Math.min(line.amount, available));
    if (amount > 0) {
      posttaxLines.push({ ...line, amount });
      available -= amount;
    }
  }
  const posttax = sum(posttaxLines.map((line) => line.amount));
  const lines: PayLine[] = [
    ...earnings,
    ...pretaxLines,
    { code: 'TAX', label: 'Income tax', amount: tax, kind: 'tax' },
    { code: 'SOCIAL', label: 'Social security', amount: social.amount, kind: 'social' },
    ...posttaxLines,
  ];
  return { employee: employee.id, period: period.id, lines, segments, gross, pretax, taxable, tax, social: social.amount, socialBase: social.base, posttax, net: taxable - tax - social.amount - posttax };
}
