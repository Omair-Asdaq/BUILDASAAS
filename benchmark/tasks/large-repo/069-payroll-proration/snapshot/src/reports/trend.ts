import type { Payroll } from '../payroll.js';
import { formatMoney } from '../util/money.js';

export interface TrendRow {
  readonly period: string;
  readonly employees: number;
  readonly gross: number;
  readonly net: number;
  /** Gross pay change from the previous settled period, in percent to 1 decimal (null for the first). */
  readonly change: number | null;
}

/** Headcount and pay per settled period, oldest first, with the change in gross pay. */
export function payTrend(payroll: Payroll): TrendRow[] {
  const rows: TrendRow[] = [];
  for (const run of payroll.runs.settled()) {
    const gross = run.payslips.reduce((total, slip) => total + slip.gross, 0);
    const net = run.payslips.reduce((total, slip) => total + slip.net, 0);
    const previous = rows[rows.length - 1];
    const change = previous === undefined || previous.gross === 0 ? null : Math.round(((gross - previous.gross) / previous.gross) * 1000) / 10;
    rows.push({ period: run.period, employees: run.payslips.length, gross, net, change });
  }
  return rows;
}

/** The trend as a text table. */
export function renderTrend(rows: readonly TrendRow[]): string {
  const header = ['period', 'employees', 'gross', 'net', 'change'];
  const cells = rows.map((row) => [row.period, String(row.employees), formatMoney(row.gross), formatMoney(row.net), row.change === null ? '' : `${row.change > 0 ? '+' : ''}${row.change.toFixed(1)}%`]);
  const widths = header.map((title, column) => Math.max(title.length, ...cells.map((cell) => (cell[column] ?? '').length)));
  const line = (cell: readonly string[]) => cell.map((value, column) => (column === 0 ? value.padEnd(widths[column] ?? 0) : value.padStart(widths[column] ?? 0))).join('  ');
  return [line(header), ...cells.map(line)].join('\n');
}
