import { describe, expect, it } from 'vitest';
import {
  approveRun,
  bankFile,
  computePayslip,
  createRun,
  execute,
  isBalanced,
  isValidIban,
  journal,
  markPaid,
  PayError,
  payrollRegister,
  payslipIn,
  periodById,
  periodsOf,
  preApprovalChecks,
  runVariance,
  vacationBalance,
  ytdReport,
} from './index.js';
import { hireHourly, hireSalaried, IBANS, lineAmount, logWeekdays, monthlyPayroll, plainPayroll, runAndApprove, smallCompany, biweeklyPayroll } from './testing/fixtures.js';

describe('pay periods', () => {
  it('has twelve monthly, twenty-four semi-monthly and back-to-back biweekly periods', () => {
    const monthly = monthlyPayroll();
    expect(periodsOf(monthly.company, 2026)).toHaveLength(12);
    expect(periodById(monthly.company, '2026-02')).toMatchObject({ start: '2026-02-01', end: '2026-02-28' });
    const semi = plainPayroll({ schedule: 'semi-monthly' });
    expect(periodsOf(semi.company, 2026)).toHaveLength(24);
    expect(periodById(semi.company, '2026-04')).toMatchObject({ start: '2026-02-16', end: '2026-02-28' });
    const biweekly = biweeklyPayroll();
    const periods = periodsOf(biweekly.company, 2026);
    expect(periods[0]).toMatchObject({ id: '2026-01', start: '2025-12-29', end: '2026-01-11', payDate: '2026-01-16' });
    expect(periods[1]?.start).toBe('2026-01-12');
    expect(periods.every((period, index) => index === 0 || period.start > (periods[index - 1]?.end ?? ''))).toBe(true);
  });

  it('pays on the working day on or before the date a period is due', () => {
    const payroll = monthlyPayroll();
    expect(payroll.period('2026-01').payDate).toBe('2026-01-30');
    expect(payroll.period('2026-05').payDate).toBe('2026-05-29');
    expect(payroll.period('2026-06').payDate).toBe('2026-06-30');
  });
});

describe('payslips', () => {
  it('pays a full month of salary with pension before tax and a union fee after it', () => {
    const payroll = smallCompany();
    const slip = computePayslip(payroll, 'E1', '2026-01');
    expect(lineAmount(slip, 'SALARY')).toBe(500_000);
    expect(slip).toMatchObject({ gross: 500_000, pretax: 25_000, taxable: 475_000, tax: 86_667, social: 30_000, posttax: 2_500, net: 355_833 });
    expect(lineAmount(slip, 'PENSION')).toBe(25_000);
    expect(lineAmount(slip, 'UNION')).toBe(2_500);
  });

  it('pays hourly employees their hours with weekly overtime past forty at time and a half', () => {
    const payroll = smallCompany();
    logWeekdays(payroll, 'H1', '2026-01-05', '2026-01-09', 9);
    logWeekdays(payroll, 'H1', '2026-01-12', '2026-01-16', 8);
    payroll.logTime({ employee: 'H1', date: '2026-01-17', hours: 2, kind: 'overtime' });
    const slip = computePayslip(payroll, 'H1', '2026-01');
    expect(lineAmount(slip, 'REGULAR')).toBe(80 * 2_500);
    expect(lineAmount(slip, 'OVERTIME')).toBe(7 * 3_750);
    expect(slip?.gross).toBe(200_000 + 26_250);
  });

  it('adds allowances and bonuses to gross pay', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'A1', '2025-01-01', 1_200_000);
    payroll.plans.addAllowance({ employee: 'A1', code: 'PHONE', amount: 3_000 });
    payroll.plans.addBonus({ employee: 'A1', period: '2026-03', amount: 50_000 });
    expect(computePayslip(payroll, 'A1', '2026-02')?.gross).toBe(103_000);
    expect(computePayslip(payroll, 'A1', '2026-03')?.gross).toBe(153_000);
    expect(lineAmount(computePayslip(payroll, 'A1', '2026-03'), 'BONUS')).toBe(50_000);
  });

  it('repays a loan in installments until it is paid off', () => {
    const payroll = smallCompany();
    const repaid = ['2026-01', '2026-02', '2026-03', '2026-04'].map((period) => lineAmount(payslipIn(payroll, runAndApprove(payroll, period).id, 'E2'), 'LOAN'));
    expect(repaid).toEqual([20_000, 20_000, 10_000, 0]);
    expect(payroll.plans.loan('L1').repaid).toBe(50_000);
  });

  it('never takes post-tax deductions past the net pay', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'A1', '2025-01-01', 1_200_000);
    payroll.plans.addDeduction({ employee: 'A1', code: 'FINE', kind: 'fixed', amount: 80_000, pretax: false });
    payroll.plans.addDeduction({ employee: 'A1', code: 'GYM', kind: 'fixed', amount: 40_000, pretax: false });
    const slip = computePayslip(payroll, 'A1', '2026-01');
    expect(lineAmount(slip, 'FINE')).toBe(80_000);
    expect(lineAmount(slip, 'GYM')).toBe(20_000);
    expect(slip?.net).toBe(0);
  });

  it('stops social security at the yearly cap', () => {
    const payroll = monthlyPayroll();
    hireSalaried(payroll, 'X1', '2025-01-01', 24_000_000);
    const social = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'].map((period) => payslipIn(payroll, runAndApprove(payroll, period).id, 'X1').social);
    expect(social).toEqual([120_000, 120_000, 120_000, 120_000, 120_000, 0]);
    expect(payroll.ytd.get('X1', 2026).socialBase).toBe(10_000_000);
  });

  it('has no payslip for anyone after the period they leave in', () => {
    const payroll = smallCompany();
    payroll.terminate('E2', '2026-02-28');
    expect(createRun(payroll, '2026-03').payslips.map((slip) => slip.employee)).toEqual(['E1', 'H1']);
    expect(computePayslip(payroll, 'E2', '2026-03')).toBeNull();
  });
});

describe('runs', () => {
  it('replaces drafts, refuses a second run once approved, and only pays approved runs', () => {
    const payroll = smallCompany();
    const first = createRun(payroll, '2026-01');
    const second = createRun(payroll, '2026-01');
    expect(payroll.runs.forPeriod('2026-01').map((run) => run.id)).toEqual([second.id]);
    expect(() => payroll.runs.get(first.id)).toThrow(PayError);
    expect(() => markPaid(payroll, second.id)).toThrow(/approve it first/);
    approveRun(payroll, second.id);
    expect(() => createRun(payroll, '2026-01')).toThrow(/approved run/);
    expect(markPaid(payroll, second.id).status).toBe('paid');
  });

  it('adds approved payslips to the year to date', () => {
    const payroll = smallCompany();
    runAndApprove(payroll, '2026-01');
    runAndApprove(payroll, '2026-02');
    createRun(payroll, '2026-03');
    const e1 = ytdReport(payroll, 2026).find((row) => row.employee === 'E1');
    expect(e1).toMatchObject({ gross: 1_000_000, tax: 173_334, social: 60_000 });
    expect(payroll.ytd.get('E1', 2026).byCode.PENSION).toBe(50_000);
  });

  it('writes a journal that balances in every cost center', () => {
    const payroll = smallCompany();
    logWeekdays(payroll, 'H1', '2026-01-05', '2026-01-09', 8);
    const run = runAndApprove(payroll, '2026-01');
    const lines = journal(payroll, run.id);
    expect(isBalanced(lines)).toBe(true);
    expect([...new Set(lines.map((line) => line.costCenter))]).toEqual(['OPS', 'SALES']);
    const wages = lines.find((line) => line.costCenter === 'OPS' && line.account === '6000');
    expect(wages?.debit).toBe(500_000 + 40 * 2_500);
  });

  it('writes the bank file for an approved run and refuses employees without a valid IBAN', () => {
    expect(IBANS.every((iban) => isValidIban(iban))).toBe(true);
    expect(isValidIban('GB82WEST12345698765431')).toBe(false);
    const payroll = smallCompany();
    const run = createRun(payroll, '2026-01');
    expect(() => bankFile(payroll, run.id)).toThrow(/not approved/);
    approveRun(payroll, run.id);
    const csv = bankFile(payroll, run.id).trim().split('\n');
    expect(csv[0]).toBe('employee,name,iban,amount');
    expect(csv).toHaveLength(4);
    expect(csv[3]).toMatch(/^TOTAL,,2,/);
    const fixed = bankFile(payroll, run.id, 'fixed').trim().split('\n');
    expect(fixed[0]).toHaveLength(89);
    const other = plainPayroll();
    hireSalaried(other, 'A1', '2025-01-01', 1_200_000);
    const otherRun = runAndApprove(other, '2026-01');
    expect(() => bankFile(other, otherRun.id)).toThrow(/no valid IBAN for A1/);
  });

  it('prints a register with a total row and flags problems before approval', () => {
    const payroll = smallCompany();
    hireSalaried(payroll, 'E3', '2025-01-01', 1_200_000);
    const run = createRun(payroll, '2026-01');
    const register = payrollRegister(payroll, run.id).split('\n');
    expect(register[0]).toMatch(/^employee\s+gross/);
    expect(register[register.length - 1]).toMatch(/^TOTAL/);
    const kinds = preApprovalChecks(payroll, run.id).map((finding) => `${finding.employee}:${finding.kind}`);
    expect(kinds).toEqual(expect.arrayContaining(['E3:no_iban', 'H1:zero_net', 'H1:no_hours']));
  });

  it('flags a big change in gross pay and lists the codes that changed between runs', () => {
    const payroll = smallCompany();
    const january = runAndApprove(payroll, '2026-01');
    payroll.plans.addBonus({ employee: 'E2', period: '2026-02', amount: 200_000 });
    const february = createRun(payroll, '2026-02');
    expect(preApprovalChecks(payroll, february.id).filter((finding) => finding.kind === 'big_change').map((finding) => finding.employee)).toEqual(['E2']);
    const e2 = runVariance(payroll, january.id, february.id).find((row) => row.employee === 'E2');
    expect(e2).toMatchObject({ before: 400_000, after: 600_000, change: 200_000 });
    expect(e2?.codes).toContain('BONUS');
  });
});

describe('vacation and commands', () => {
  it('accrues vacation every period employed and counts working days taken', () => {
    const payroll = smallCompany();
    payroll.addLeave({ employee: 'E1', from: '2026-02-02', to: '2026-02-04', kind: 'vacation' });
    expect(vacationBalance(payroll, 'E1', '2026-03-15')).toEqual({ accrued: 16.7, taken: 3, unused: 13.7 });
    expect(() => payroll.addLeave({ employee: 'E1', from: '2026-02-04', to: '2026-02-05', kind: 'sick' })).toThrow(/already has vacation/);
  });

  it('runs commands and reports payroll errors as results', () => {
    const payroll = monthlyPayroll();
    expect(execute(payroll, { type: 'hire', id: 'C1', hiredOn: '2025-03-01', iban: IBANS[3] }).ok).toBe(true);
    expect(execute(payroll, { type: 'salary', employee: 'C1', effective: '2025-03-01', annual: '36,000.00' }).ok).toBe(true);
    const run = execute(payroll, { type: 'run', period: '2026-01' });
    expect(run.ok).toBe(true);
    const runId = (run as { value: { id: string } }).value.id;
    expect(execute(payroll, { type: 'approve', run: runId }).ok).toBe(true);
    const slip = execute(payroll, { type: 'payslip', run: runId, employee: 'C1' });
    expect(slip.ok && (slip.value as { gross: number }).gross).toBe(300_000);
    expect(execute(payroll, { type: 'hire', id: 'C1', hiredOn: '2025-03-01' })).toMatchObject({ ok: false, code: 'duplicate' });
    expect(execute(payroll, { type: 'preview', employee: 'NOPE', period: '2026-01' })).toMatchObject({ ok: false, code: 'unknown_employee' });
  });

  it('will not approve a run with problems unless forced', () => {
    const payroll = monthlyPayroll();
    hireHourly(payroll, 'H9', '2025-01-01', 2_000);
    const run = createRun(payroll, '2026-01');
    expect(execute(payroll, { type: 'approve', run: run.id })).toMatchObject({ ok: false, code: 'invalid_state' });
    expect(execute(payroll, { type: 'approve', run: run.id, force: true }).ok).toBe(true);
  });
});
