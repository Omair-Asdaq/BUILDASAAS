import type { Payslip, PayLine } from '../pay/payslip.js';
import type { Payroll } from '../payroll.js';
import { formatMoney } from '../util/money.js';

const WIDTH = 56;

function row(label: string, amount: string, ytd?: string): string {
  const right = ytd === undefined ? amount.padStart(14) : `${amount.padStart(14)}${ytd.padStart(14)}`;
  return `${label.slice(0, WIDTH - right.length - 1).padEnd(WIDTH - right.length)}${right}`;
}

/** A payslip as text: header, earnings, deductions, taxes and net pay, with year-to-date amounts per code. */
export function renderPayslip(payroll: Payroll, slip: Payslip): string {
  const employee = payroll.employee(slip.employee);
  const period = payroll.period(slip.period);
  const ytd = payroll.ytd.get(employee.id, period.year).byCode;
  const section = (title: string, lines: readonly PayLine[]) =>
    lines.length === 0 ? [] : [title, ...lines.map((line) => row(`  ${line.label}`, formatMoney(line.amount), formatMoney(ytd[line.code] ?? 0)))];
  const out = [
    payroll.company.name,
    `${employee.name} (${employee.id})  ${employee.costCenter}`,
    `Period ${period.id}: ${period.start} to ${period.end}, paid ${period.payDate}`,
    '-'.repeat(WIDTH),
    row('', 'this period', 'year to date'),
    ...section('Earnings', slip.lines.filter((line) => line.kind === 'earning')),
    row('Gross pay', formatMoney(slip.gross)),
    ...section('Before tax', slip.lines.filter((line) => line.kind === 'pretax')),
    ...section('Taxes', slip.lines.filter((line) => line.kind === 'tax' || line.kind === 'social')),
    ...section('After tax', slip.lines.filter((line) => line.kind === 'posttax')),
    '-'.repeat(WIDTH),
    row('Net pay', formatMoney(slip.net, payroll.company.currency)),
  ];
  return out.join('\n');
}
