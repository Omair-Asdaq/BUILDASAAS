// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { approveRun, computePayslip, createRun, isBalanced, journal, vacationBalance } from '../snapshot/src/index.js';
import type { Payslip } from '../snapshot/src/index.js';
import { biweeklyPayroll, HOLIDAYS_2026, hireSalaried, lineAmount, linesOf, monthlyPayroll, plainPayroll, runAndApprove } from '../snapshot/src/testing/fixtures.js';

interface Segment {
  from: string;
  to: string;
  annualSalary: number;
  units: number;
  periodUnits: number;
  amount: number;
}

function segments(slip: Payslip | null): Segment[] | undefined {
  return (slip as unknown as { segments?: Segment[] } | null)?.segments;
}

function salaries(slip: Payslip | null): number[] {
  return linesOf(slip, 'SALARY').map((line) => line.amount);
}

describe('salary segments', () => {
  it('pays a full period as one segment', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'S1', '2025-01-01', 6_000_000);
    const slip = computePayslip(payroll, 'S1', '2026-03');
    expect(segments(slip)).toEqual([{ from: '2026-03-01', to: '2026-03-31', annualSalary: 6_000_000, units: 31, periodUnits: 31, amount: 500_000 }]);
    expect(salaries(slip)).toEqual([500_000]);
  });

  it('prorates a hire in the middle of a month by calendar days', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'N1', '2026-03-10', 7_200_000);
    const slip = computePayslip(payroll, 'N1', '2026-03');
    expect(segments(slip)).toEqual([{ from: '2026-03-10', to: '2026-03-31', annualSalary: 7_200_000, units: 22, periodUnits: 31, amount: 425_806 }]);
    expect(salaries(slip)).toEqual([425_806]);
    expect(slip?.gross).toBe(425_806);
  });

  it('prorates a leaver up to the last day and pays nothing after', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'L1', '2025-01-01', 7_200_000, { vacationDaysPerYear: 0 });
    payroll.terminate('L1', '2026-04-20');
    const slip = computePayslip(payroll, 'L1', '2026-04');
    expect(salaries(slip)).toEqual([400_000]);
    expect(slip?.gross).toBe(400_000);
    expect(computePayslip(payroll, 'L1', '2026-05')).toBeNull();
  });

  it('splits a period where a new contract takes effect', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'R1', '2025-01-01', 6_000_000);
    payroll.addContract({ employee: 'R1', effective: '2026-05-16', kind: 'salaried', annualSalary: 7_200_000 });
    const slip = computePayslip(payroll, 'R1', '2026-05');
    expect(segments(slip)).toEqual([
      { from: '2026-05-01', to: '2026-05-15', annualSalary: 6_000_000, units: 15, periodUnits: 31, amount: 241_935 },
      { from: '2026-05-16', to: '2026-05-31', annualSalary: 7_200_000, units: 16, periodUnits: 31, amount: 309_677 },
    ]);
    expect(salaries(slip)).toEqual([241_935, 309_677]);
    expect(slip?.gross).toBe(551_612);
  });

  it('counts working days, without weekends and holidays, on a working-days basis', () => {
    const payroll = plainPayroll({ proration: 'working-days', holidays: HOLIDAYS_2026 });
    hireSalaried(payroll, 'N1', '2026-03-10', 7_200_000);
    hireSalaried(payroll, 'N2', '2026-05-18', 7_200_000);
    expect(segments(computePayslip(payroll, 'N1', '2026-03'))).toEqual([{ from: '2026-03-10', to: '2026-03-31', annualSalary: 7_200_000, units: 16, periodUnits: 22, amount: 436_364 }]);
    expect(segments(computePayslip(payroll, 'N2', '2026-05'))).toEqual([{ from: '2026-05-18', to: '2026-05-31', annualSalary: 7_200_000, units: 9, periodUnits: 20, amount: 270_000 }]);
  });

  it('prorates semi-monthly and biweekly periods by their own days', () => {
    const semi = plainPayroll({ schedule: 'semi-monthly' });
    hireSalaried(semi, 'M1', '2026-02-20', 4_800_000);
    expect(salaries(computePayslip(semi, 'M1', '2026-04'))).toEqual([138_462]);
    const biweekly = biweeklyPayroll();
    hireSalaried(biweekly, 'W1', '2026-01-05', 5_200_000);
    const slip = computePayslip(biweekly, 'W1', '2026-01');
    expect(segments(slip)).toEqual([{ from: '2026-01-05', to: '2026-01-11', annualSalary: 5_200_000, units: 7, periodUnits: 14, amount: 100_000 }]);
  });
});

describe('unpaid leave', () => {
  it('takes unpaid days off the units by calendar days', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'U1', '2025-01-01', 6_000_000);
    payroll.addLeave({ employee: 'U1', from: '2026-06-08', to: '2026-06-12', kind: 'unpaid' });
    const slip = computePayslip(payroll, 'U1', '2026-06');
    expect(segments(slip)?.map((segment) => [segment.units, segment.periodUnits, segment.amount])).toEqual([[25, 30, 416_667]]);
  });

  it('takes unpaid working days off on a working-days basis', () => {
    const payroll = plainPayroll({ proration: 'working-days' });
    hireSalaried(payroll, 'U1', '2025-01-01', 6_000_000);
    payroll.addLeave({ employee: 'U1', from: '2026-06-06', to: '2026-06-12', kind: 'unpaid' });
    expect(salaries(computePayslip(payroll, 'U1', '2026-06'))).toEqual([386_364]);
  });

  it('lists a segment with no units but pays it no line', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'R2', '2025-01-01', 6_000_000);
    payroll.addContract({ employee: 'R2', effective: '2026-06-16', kind: 'salaried', annualSalary: 7_200_000 });
    payroll.addLeave({ employee: 'R2', from: '2026-06-16', to: '2026-06-30', kind: 'unpaid' });
    const slip = computePayslip(payroll, 'R2', '2026-06');
    expect(segments(slip)).toEqual([
      { from: '2026-06-01', to: '2026-06-15', annualSalary: 6_000_000, units: 15, periodUnits: 30, amount: 250_000 },
      { from: '2026-06-16', to: '2026-06-30', annualSalary: 7_200_000, units: 0, periodUnits: 30, amount: 0 },
    ]);
    expect(salaries(slip)).toEqual([250_000]);
  });
});

describe('benefits', () => {
  it('prorates fixed deductions by the employed share but not percentages or loans', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'N2', '2026-03-10', 7_200_000);
    payroll.plans.addDeduction({ employee: 'N2', code: 'UNION', kind: 'fixed', amount: 3_100, pretax: false });
    payroll.plans.addDeduction({ employee: 'N2', code: 'PARKING', kind: 'fixed', amount: 6_200, pretax: true });
    payroll.plans.addDeduction({ employee: 'N2', code: 'PENSION', kind: 'percent', amount: 5, pretax: true });
    payroll.plans.addLoan({ id: 'L9', employee: 'N2', principal: 100_000, installment: 10_000, startPeriod: '2026-03' });
    const slip = computePayslip(payroll, 'N2', '2026-03');
    expect(lineAmount(slip, 'UNION')).toBe(2_200);
    expect(lineAmount(slip, 'PARKING')).toBe(4_400);
    expect(lineAmount(slip, 'PENSION')).toBe(21_290);
    expect(lineAmount(slip, 'LOAN')).toBe(10_000);
    expect(slip?.taxable).toBe(425_806 - 4_400 - 21_290);
  });

  it('leaves unpaid leave out of the share', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'U2', '2025-01-01', 6_000_000);
    payroll.plans.addDeduction({ employee: 'U2', code: 'GYM', kind: 'fixed', amount: 4_000, pretax: false });
    payroll.addLeave({ employee: 'U2', from: '2026-06-01', to: '2026-06-15', kind: 'unpaid' });
    expect(lineAmount(computePayslip(payroll, 'U2', '2026-06'), 'GYM')).toBe(2_000);
  });
});

describe('retro pay', () => {
  it('pays a raise back-dated into approved periods, oldest first', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'B1', '2025-01-01', 6_000_000);
    runAndApprove(payroll, '2026-01');
    runAndApprove(payroll, '2026-02');
    payroll.addContract({ employee: 'B1', effective: '2026-01-01', kind: 'salaried', annualSalary: 7_200_000 });
    const slip = computePayslip(payroll, 'B1', '2026-03');
    expect(linesOf(slip, 'RETRO').map((line) => [line.label, line.amount])).toEqual([
      ['Retro pay 2026-01-01..2026-01-31', 100_000],
      ['Retro pay 2026-02-01..2026-02-28', 100_000],
    ]);
    expect(salaries(slip)).toEqual([600_000]);
    expect(slip?.gross).toBe(800_000);
  });

  it('pays the difference of a period split by the back-dated change only', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'B2', '2025-01-01', 6_000_000);
    runAndApprove(payroll, '2026-01');
    runAndApprove(payroll, '2026-02');
    payroll.addContract({ employee: 'B2', effective: '2026-02-15', kind: 'salaried', annualSalary: 7_200_000 });
    expect(linesOf(computePayslip(payroll, 'B2', '2026-03'), 'RETRO').map((line) => [line.label, line.amount])).toEqual([['Retro pay 2026-02-01..2026-02-28', 50_000]]);
  });

  it('corrects a period once, and takes back a back-dated cut', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'B3', '2025-01-01', 6_000_000);
    runAndApprove(payroll, '2026-01');
    payroll.addContract({ employee: 'B3', effective: '2026-01-01', kind: 'salaried', annualSalary: 7_200_000 });
    runAndApprove(payroll, '2026-02');
    expect(lineAmount(computePayslip(payroll, 'B3', '2026-03'), 'RETRO')).toBe(0);
    payroll.addContract({ employee: 'B3', effective: '2026-02-01', kind: 'salaried', annualSalary: 4_800_000 });
    const slip = computePayslip(payroll, 'B3', '2026-03');
    expect(linesOf(slip, 'RETRO').map((line) => [line.label, line.amount])).toEqual([['Retro pay 2026-02-01..2026-02-28', -200_000]]);
    expect(slip?.gross).toBe(400_000 - 200_000);
  });

  it('only corrects periods with an approved run', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'B4', '2025-01-01', 6_000_000);
    runAndApprove(payroll, '2026-01');
    createRun(payroll, '2026-02');
    payroll.addContract({ employee: 'B4', effective: '2026-01-01', kind: 'salaried', annualSalary: 7_200_000 });
    expect(linesOf(computePayslip(payroll, 'B4', '2026-03'), 'RETRO').map((line) => line.label)).toEqual(['Retro pay 2026-01-01..2026-01-31']);
    const february = createRun(payroll, '2026-02').payslips[0] ?? null;
    expect(linesOf(february, 'RETRO').map((line) => line.amount)).toEqual([100_000]);
    expect(salaries(february)).toEqual([600_000]);
    approveRun(payroll, payroll.runs.forPeriod('2026-02')[0]?.id ?? '');
    expect(lineAmount(computePayslip(payroll, 'B4', '2026-03'), 'RETRO')).toBe(0);
  });

  it('taxes retro pay and counts it in the social security base', () => {
    const payroll = monthlyPayroll();
    hireSalaried(payroll, 'B5', '2025-01-01', 6_000_000);
    runAndApprove(payroll, '2026-01');
    payroll.addContract({ employee: 'B5', effective: '2026-01-01', kind: 'salaried', annualSalary: 7_200_000 });
    const run = runAndApprove(payroll, '2026-02');
    const slip = run.payslips.find((candidate) => candidate.employee === 'B5') ?? null;
    expect(slip).toMatchObject({ gross: 700_000, taxable: 700_000, tax: 176_667, social: 42_000 });
    expect(payroll.ytd.get('B5', 2026).socialBase).toBe(1_200_000);
    expect(payroll.ytd.get('B5', 2026).byCode.RETRO).toBe(100_000);
    expect(isBalanced(journal(payroll, run.id))).toBe(true);
  });
});

describe('final pay', () => {
  it('pays out unused vacation in the period the employee leaves', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'F1', '2026-01-01', 5_200_000);
    payroll.addLeave({ employee: 'F1', from: '2026-03-02', to: '2026-03-04', kind: 'vacation' });
    payroll.terminate('F1', '2026-06-30');
    expect(vacationBalance(payroll, 'F1', '2026-06-30')).toEqual({ accrued: 10.02, taken: 3, unused: 7.02 });
    const slip = computePayslip(payroll, 'F1', '2026-06');
    expect(lineAmount(slip, 'VACATION_PAYOUT')).toBe(140_400);
    expect(slip?.gross).toBe(433_333 + 140_400);
    expect(lineAmount(computePayslip(payroll, 'F1', '2026-05'), 'VACATION_PAYOUT')).toBe(0);
  });

  it('accrues vacation by the employed share of partial periods', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'F2', '2026-01-16', 5_200_000);
    payroll.terminate('F2', '2026-03-20');
    expect(vacationBalance(payroll, 'F2', '2026-03-20').accrued).toBe(3.61);
    const slip = computePayslip(payroll, 'F2', '2026-03');
    expect(salaries(slip)).toEqual([279_570]);
    expect(lineAmount(slip, 'VACATION_PAYOUT')).toBe(72_200);
  });

  it('accrues less in a period with unpaid leave', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'V1', '2025-01-01', 5_200_000);
    payroll.addLeave({ employee: 'V1', from: '2026-02-01', to: '2026-02-14', kind: 'unpaid' });
    expect(vacationBalance(payroll, 'V1', '2026-02-28').accrued).toBe(22.54);
  });

  it('pays out at the rate of the contract on the last day, and nothing when vacation is used up', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'F4', '2025-01-01', 5_200_000);
    payroll.addContract({ employee: 'F4', effective: '2026-04-01', kind: 'salaried', annualSalary: 7_800_000 });
    payroll.terminate('F4', '2026-04-30');
    expect(lineAmount(computePayslip(payroll, 'F4', '2026-04'), 'VACATION_PAYOUT')).toBe(801_600);
    hireSalaried(payroll, 'F5', '2026-01-01', 5_200_000);
    payroll.addLeave({ employee: 'F5', from: '2026-02-02', to: '2026-02-13', kind: 'vacation' });
    payroll.terminate('F5', '2026-03-31');
    expect(linesOf(computePayslip(payroll, 'F5', '2026-03'), 'VACATION_PAYOUT')).toEqual([]);
  });
});
