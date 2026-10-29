import { PayError } from '../errors.js';
import type { PayErrorCode } from '../errors.js';
import { bankFile } from '../exports/bank.js';
import { isBalanced, journal } from '../exports/journal.js';
import { vacationBalance } from '../leave/vacation.js';
import type { LeaveKind } from '../leave/leave.js';
import { employerCosts } from '../pay/employer.js';
import { grossUp } from '../pay/grossup.js';
import { computePayslip } from '../pay/payslip.js';
import { approveRun, createRun, markPaid, payslipIn } from '../pay/runs.js';
import type { Payroll } from '../payroll.js';
import { preApprovalChecks } from '../reports/checks.js';
import { headcount, payrollRegister, ytdReport } from '../reports/register.js';
import { runVariance } from '../reports/variance.js';
import { parseMoney } from '../util/money.js';

export type Command =
  | { type: 'hire'; id: string; name?: string; hiredOn: string; costCenter?: string; vacationDaysPerYear?: number; iban?: string }
  | { type: 'terminate'; id: string; date: string }
  | { type: 'salary'; employee: string; effective: string; annual: string }
  | { type: 'hourly'; employee: string; effective: string; rate: string; hoursPerWeek?: number }
  | { type: 'time'; employee: string; date: string; hours: number; overtime?: boolean }
  | { type: 'leave'; employee: string; from: string; to: string; kind: LeaveKind }
  | { type: 'deduction'; employee: string; code: string; percent?: number; amount?: string; pretax?: boolean; from?: string; to?: string }
  | { type: 'allowance'; employee: string; code: string; amount: string; from?: string; to?: string }
  | { type: 'bonus'; employee: string; period: string; amount: string; label?: string }
  | { type: 'loan'; id: string; employee: string; principal: string; installment: string; startPeriod: string }
  | { type: 'preview'; employee: string; period: string }
  | { type: 'run'; period: string }
  | { type: 'checks'; run: string; threshold?: number }
  | { type: 'approve'; run: string; force?: boolean }
  | { type: 'pay'; run: string }
  | { type: 'payslip'; run: string; employee: string }
  | { type: 'journal'; run: string }
  | { type: 'bank'; run: string; format?: 'csv' | 'fixed' }
  | { type: 'register'; run: string }
  | { type: 'variance'; before: string; after: string }
  | { type: 'employer-costs'; run: string; socialRate: number; pensionMatch: number; pensionCode: string }
  | { type: 'gross-up'; net: string }
  | { type: 'vacation'; employee: string; asOf: string }
  | { type: 'headcount'; date: string }
  | { type: 'ytd'; year: number };

export type CommandResult = { ok: true; value: unknown } | { ok: false; code: PayErrorCode; message: string };

/** Runs one command against the payroll; a payroll error comes back as `{ ok: false }`, anything else throws. */
export function execute(payroll: Payroll, command: Command): CommandResult {
  try {
    return { ok: true, value: dispatch(payroll, command) };
  } catch (error) {
    if (error instanceof PayError) {
      return { ok: false, code: error.code, message: error.message };
    }
    throw error;
  }
}

/** Runs commands in order, stopping at the first that fails; returns every result up to it. */
export function executeAll(payroll: Payroll, commands: readonly Command[]): CommandResult[] {
  const results: CommandResult[] = [];
  for (const command of commands) {
    const result = execute(payroll, command);
    results.push(result);
    if (!result.ok) {
      break;
    }
  }
  return results;
}

function dispatch(payroll: Payroll, command: Command): unknown {
  switch (command.type) {
    case 'hire':
      return payroll.hire({ id: command.id, name: command.name, hiredOn: command.hiredOn, costCenter: command.costCenter, vacationDaysPerYear: command.vacationDaysPerYear, iban: command.iban ?? null });
    case 'terminate':
      return payroll.terminate(command.id, command.date);
    case 'salary':
      return payroll.addContract({ employee: command.employee, effective: command.effective, kind: 'salaried', annualSalary: parseMoney(command.annual) });
    case 'hourly':
      return payroll.addContract({ employee: command.employee, effective: command.effective, kind: 'hourly', hourlyRate: parseMoney(command.rate), hoursPerWeek: command.hoursPerWeek });
    case 'time':
      return payroll.logTime({ employee: command.employee, date: command.date, hours: command.hours, kind: command.overtime === true ? 'overtime' : 'regular' });
    case 'leave':
      return payroll.addLeave({ employee: command.employee, from: command.from, to: command.to, kind: command.kind });
    case 'deduction': {
      payroll.employee(command.employee);
      if ((command.percent === undefined) === (command.amount === undefined)) {
        throw new PayError('invalid_input', 'a deduction has a percent or an amount');
      }
      return payroll.plans.addDeduction({
        employee: command.employee,
        code: command.code,
        kind: command.percent === undefined ? 'fixed' : 'percent',
        amount: command.percent ?? parseMoney(command.amount as string),
        pretax: command.pretax ?? false,
        from: command.from,
        to: command.to,
      });
    }
    case 'allowance':
      payroll.employee(command.employee);
      return payroll.plans.addAllowance({ employee: command.employee, code: command.code, amount: parseMoney(command.amount), from: command.from, to: command.to });
    case 'bonus':
      payroll.employee(command.employee);
      payroll.period(command.period);
      return payroll.plans.addBonus({ employee: command.employee, period: command.period, amount: parseMoney(command.amount), label: command.label });
    case 'loan':
      payroll.employee(command.employee);
      payroll.period(command.startPeriod);
      return payroll.plans.addLoan({ id: command.id, employee: command.employee, principal: parseMoney(command.principal), installment: parseMoney(command.installment), startPeriod: command.startPeriod });
    case 'preview': {
      const slip = computePayslip(payroll, command.employee, command.period);
      if (slip === null) {
        throw new PayError('no_contract', `${command.employee} has no pay for ${command.period}`);
      }
      return slip;
    }
    case 'run':
      return createRun(payroll, command.period);
    case 'checks':
      return preApprovalChecks(payroll, command.run, command.threshold);
    case 'approve': {
      const findings = preApprovalChecks(payroll, command.run).filter((finding) => finding.kind !== 'big_change');
      if (findings.length > 0 && command.force !== true) {
        throw new PayError('invalid_state', `run ${command.run} has ${findings.length} problem(s): ${findings.map((finding) => `${finding.employee} ${finding.kind}`).join(', ')}`);
      }
      return approveRun(payroll, command.run);
    }
    case 'pay':
      return markPaid(payroll, command.run);
    case 'payslip':
      return payslipIn(payroll, command.run, command.employee);
    case 'journal': {
      const lines = journal(payroll, command.run);
      return { lines, balanced: isBalanced(lines) };
    }
    case 'bank':
      return bankFile(payroll, command.run, command.format);
    case 'register':
      return payrollRegister(payroll, command.run);
    case 'variance':
      return runVariance(payroll, command.before, command.after);
    case 'employer-costs':
      return employerCosts(payroll, command.run, { socialRate: command.socialRate, pensionMatch: command.pensionMatch, pensionCode: command.pensionCode });
    case 'gross-up':
      return grossUp(payroll.company, parseMoney(command.net));
    case 'vacation':
      return vacationBalance(payroll, command.employee, command.asOf);
    case 'headcount':
      return headcount(payroll, command.date);
    case 'ytd':
      return ytdReport(payroll, command.year);
    default: {
      const unknown: never = command;
      throw new PayError('invalid_input', `unknown command ${JSON.stringify(unknown)}`);
    }
  }
}
