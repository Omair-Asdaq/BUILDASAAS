import { describe, expect, it } from 'vitest';
import {
  allocate,
  allocateRunCost,
  Benefits,
  computePayslip,
  createRun,
  Departments,
  employerCosts,
  formatMoney,
  garnish,
  grossUp,
  importEmployees,
  LeaveRequests,
  loadState,
  netFromGross,
  parseCsv,
  parseLine,
  parseMoney,
  parseScript,
  projectYear,
  quarterlyTotals,
  runCalendar,
  saveState,
  TimesheetApprovals,
  tenure,
  turnover,
  executeAll,
} from './index.js';
import { hireHourly, hireSalaried, IBANS, lineAmount, monthlyPayroll, plainPayroll, runAndApprove, smallCompany } from './testing/fixtures.js';

describe('money and text', () => {
  it('formats, parses and splits money in whole cents', () => {
    expect(formatMoney(123_456_789)).toBe('1,234,567.89');
    expect(formatMoney(-5, 'EUR')).toBe('EUR -0.05');
    expect(parseMoney('52,000.5')).toBe(5_200_050);
    expect(() => parseMoney('12.345')).toThrow();
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(1_000, [60, 40])).toEqual([600, 400]);
  });

  it('parses CSV with quoted fields and imports employees row by row', () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n\r\n1,2,3\n')).toEqual([
      ['a', 'b, c', 'say "hi"'],
      ['1', '2', '3'],
    ]);
    const payroll = plainPayroll();
    const result = importEmployees(payroll, 'id,name,hiredOn,costCenter\nP1,"Lee, Ann",2026-01-05,OPS\nbad id,X,2026-01-05,OPS\nP2,Bo,2026-02-30,OPS\nP3,Cy,2026-03-01,\n');
    expect(result.imported).toBe(2);
    expect(result.errors.map((error) => error.line)).toEqual([3, 4]);
    expect(payroll.employee('P1')).toMatchObject({ name: 'Lee, Ann', costCenter: 'OPS' });
    expect(payroll.employee('P3').costCenter).toBe('GENERAL');
  });

  it('parses terminal lines and scripts into commands', () => {
    expect(parseLine('hire E7 2026-01-05 --name "Ann Lee" --center OPS')).toEqual({ type: 'hire', id: 'E7', hiredOn: '2026-01-05', name: 'Ann Lee', costCenter: 'OPS', iban: undefined, vacationDaysPerYear: undefined });
    expect(parseLine('time E7 2026-01-06 7.5 --overtime')).toMatchObject({ type: 'time', hours: 7.5, overtime: true });
    expect(() => parseLine('leave E7 2026-01-06 2026-01-07 holiday')).toThrow(/not a kind of leave/);
    const payroll = plainPayroll();
    const results = executeAll(payroll, parseScript('# setup\nhire E7 2025-01-06\nsalary E7 2025-01-06 24,000.00\n\nrun 2026-01\nrun 2026-13\nrun 2026-02\n'));
    expect(results.map((result) => result.ok)).toEqual([true, true, true, false]);
  });
});

describe('pay tools', () => {
  it('grosses up a net amount to the smallest gross that pays it', () => {
    const payroll = monthlyPayroll();
    const gross = grossUp(payroll.company, 300_000);
    expect(netFromGross(payroll.company, gross)).toBeGreaterThanOrEqual(300_000);
    expect(netFromGross(payroll.company, gross - 1)).toBeLessThan(300_000);
  });

  it('works out employer costs with a capped pension match', () => {
    const payroll = smallCompany();
    const run = createRun(payroll, '2026-01');
    const costs = employerCosts(payroll, run.id, { socialRate: 8, pensionMatch: 3, pensionCode: 'PENSION' });
    expect(costs.find((cost) => cost.employee === 'E1')).toEqual({ employee: 'E1', gross: 500_000, social: 40_000, pension: 15_000, total: 555_000 });
    expect(costs.find((cost) => cost.employee === 'E2')?.pension).toBe(0);
  });

  it('enrolls employees in benefits as a fixed deduction of their share', () => {
    const payroll = smallCompany();
    const benefits = new Benefits(payroll);
    benefits.addPlan({ code: 'HEALTH', label: 'Health plan', premiums: { employee: 40_000, 'employee+spouse': 70_000, family: 100_000 }, employerShare: 75, pretax: true });
    expect(benefits.employeeCost('HEALTH', 'family')).toBe(25_000);
    benefits.enroll('E2', 'HEALTH', 'family', '2026-01-01');
    expect(() => benefits.enroll('E2', 'HEALTH', 'employee', '2026-02-01')).toThrow(/already enrolled/);
    const slip = computePayslip(payroll, 'E2', '2026-02');
    expect(lineAmount(slip, 'HEALTH')).toBe(25_000);
    expect(slip?.taxable).toBe(400_000 - 25_000);
    expect(benefits.employerInvoice('2026-02-01')).toEqual([{ plan: 'HEALTH', enrolled: 1, employer: 75_000, employees: 25_000 }]);
  });

  it('garnishes in priority order without touching the protected amount', () => {
    expect(
      garnish(200_000, [
        { id: 'G1', percent: 25, protectedAmount: 120_000, balance: 1_000_000 },
        { id: 'G2', percent: 25, protectedAmount: 120_000, balance: 1_000_000 },
      ]),
    ).toEqual([
      { id: 'G1', amount: 50_000 },
      { id: 'G2', amount: 30_000 },
    ]);
    expect(garnish(200_000, [{ id: 'G3', percent: 50, protectedAmount: 0, balance: 7_500 }])).toEqual([{ id: 'G3', amount: 7_500 }]);
  });

  it('splits a run cost across cost centers', () => {
    const payroll = smallCompany();
    const run = createRun(payroll, '2026-01');
    expect(allocateRunCost(payroll, run.id, [{ employee: 'E1', shares: { OPS: 2, RND: 1 } }])).toEqual({ OPS: 333_333, RND: 166_667, SALES: 400_000 });
  });

  it('projects a year of salary for staff employed all year', () => {
    const payroll = plainPayroll({ socialCap: 0 });
    hireSalaried(payroll, 'A1', '2025-01-01', 1_200_000);
    hireSalaried(payroll, 'A2', '2024-05-01', 2_400_000);
    expect(projectYear(payroll, 2026, 10)).toEqual([
      { employee: 'A1', periods: 12, gross: 1_200_000, employerSocial: 120_000, total: 1_320_000 },
      { employee: 'A2', periods: 12, gross: 2_400_000, employerSocial: 240_000, total: 2_640_000 },
    ]);
  });
});

describe('around the payroll', () => {
  it('saves and loads a payroll with its runs, loans and year to date', () => {
    const payroll = smallCompany();
    runAndApprove(payroll, '2026-01');
    runAndApprove(payroll, '2026-02');
    const loaded = loadState(saveState(payroll));
    expect(loaded.ytd.get('E1', 2026)).toEqual(payroll.ytd.get('E1', 2026));
    expect(loaded.plans.loan('L1').repaid).toBe(40_000);
    expect(createRun(loaded, '2026-03').id).toBe('RUN-3');
    expect(JSON.stringify(saveState(loaded).runs.slice(0, 2))).toBe(JSON.stringify(saveState(payroll).runs));
  });

  it('approves leave requests against the vacation balance', () => {
    const payroll = smallCompany();
    const requests = new LeaveRequests(payroll);
    const big = requests.request({ employee: 'E1', from: '2026-02-02', to: '2026-02-27', kind: 'vacation' });
    expect(big.days).toBe(20);
    expect(() => requests.approve(big.id)).toThrow(/vacation days/);
    requests.reject(big.id);
    const small = requests.request({ employee: 'E1', from: '2026-02-02', to: '2026-02-06', kind: 'vacation' });
    expect(requests.approve(small.id)).toMatchObject({ from: '2026-02-02', to: '2026-02-06' });
    expect(() => requests.cancel(small.id)).toThrow(/only a pending request/);
  });

  it('tracks timesheet sign-off for hourly employees', () => {
    const payroll = monthlyPayroll();
    hireHourly(payroll, 'H1', '2025-01-01', 2_000);
    const approvals = new TimesheetApprovals(payroll);
    payroll.logTime({ employee: 'H1', date: '2026-02-03', hours: 8 });
    expect(approvals.submit('H1', '2026-02-02').hours).toBe(8);
    expect(() => approvals.submit('H1', '2026-02-02')).toThrow(/already submitted/);
    approvals.reject('H1', '2026-02-02', 'missing Friday');
    approvals.submit('H1', '2026-02-02');
    approvals.approve('H1', '2026-02-02');
    expect(() => approvals.status('H1', '2026-02-03')).toThrow(/not a Monday/);
    const weeks = approvals.outstanding(payroll.period('2026-02')).map((record) => record.week);
    expect(weeks).toEqual(['2026-01-26', '2026-02-09', '2026-02-16', '2026-02-23']);
  });

  it('compares department budgets with gross pay in settled runs', () => {
    const payroll = smallCompany();
    const departments = new Departments(payroll);
    departments.add({ costCenter: 'OPS', manager: 'E1' });
    departments.setBudget('OPS', 2026, 6_000_000);
    runAndApprove(payroll, '2026-01');
    runAndApprove(payroll, '2026-02');
    expect(departments.unassigned()).toEqual(['E2']);
    expect(departments.budgetReport(2026)).toEqual([
      { costCenter: '?', budget: null, actual: 800_000, used: null },
      { costCenter: 'OPS', budget: 6_000_000, actual: 1_000_000, used: 17 },
    ]);
  });

  it('dates the payroll calendar and sums quarters', () => {
    const payroll = smallCompany();
    const calendar = runCalendar(payroll.company, 2026);
    expect(calendar[0]).toEqual({ period: '2026-01', start: '2026-01-01', end: '2026-01-31', cutoff: '2026-01-26', approveBy: '2026-01-28', payDate: '2026-01-30' });
    for (const period of ['2026-01', '2026-02', '2026-03', '2026-04']) {
      runAndApprove(payroll, period);
    }
    const quarters = quarterlyTotals(payroll, 2026);
    expect(quarters.map((quarter) => quarter.gross)).toEqual([2_700_000, 900_000, 0, 0]);
    expect(quarters[0]?.employees).toBe(3);
  });

  it('reports turnover and tenure', () => {
    const payroll = plainPayroll();
    hireSalaried(payroll, 'T1', '2024-01-01', 1_200_000);
    hireSalaried(payroll, 'T2', '2026-03-01', 1_200_000);
    hireSalaried(payroll, 'T3', '2025-01-01', 1_200_000);
    payroll.terminate('T3', '2026-06-30');
    expect(turnover(payroll, 2026)).toEqual({ hires: 1, leavers: 1, averageHeadcount: 2.3, rate: 43.5 });
    expect(tenure(payroll, '2026-12-31').map((row) => [row.employee, row.years])).toEqual([
      ['T1', 3],
      ['T2', 0],
      ['T3', 1],
    ]);
  });

  it('refuses employees with a bad id, a date that does not exist, or leaving before joining', () => {
    const payroll = plainPayroll();
    expect(() => payroll.hire({ id: 'x', hiredOn: '2026-01-01' })).toThrow(/employee id/);
    expect(() => payroll.hire({ id: 'X1', hiredOn: '2026-02-29' })).toThrow(/does not exist/);
    payroll.hire({ id: 'X1', hiredOn: '2026-02-01', iban: IBANS[0] });
    expect(() => payroll.terminate('X1', '2026-01-31')).toThrow(/before joining/);
  });
});
