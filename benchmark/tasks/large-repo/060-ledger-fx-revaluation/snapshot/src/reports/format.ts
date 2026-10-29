import type { TrialBalance } from '../balances/trial-balance.js';
import { money, toDecimal } from '../money.js';
import type { BalanceSheet } from './balance-sheet.js';
import type { IncomeStatement } from './income-statement.js';
import type { StatementLine } from './statement-line.js';

function amount(value: number, currency: string): string {
  return toDecimal(money(value, currency));
}

function table(rows: readonly string[][]): string {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
    });
  }
  return rows
    .map((row) =>
      row
        .map((cell, index) => (index === 0 || index === 1 ? cell.padEnd(widths[index] ?? 0) : cell.padStart(widths[index] ?? 0)))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

export function renderTrialBalance(tb: TrialBalance): string {
  const rows = tb.rows
    .filter((row) => row.debit !== 0 || row.credit !== 0)
    .map((row) => [
      row.code,
      row.name,
      row.debit === 0 ? '' : amount(row.debit, tb.currency),
      row.credit === 0 ? '' : amount(row.credit, tb.currency),
    ]);
  rows.push(['', 'Total', amount(tb.totalDebit, tb.currency), amount(tb.totalCredit, tb.currency)]);
  return `Trial balance ${tb.entityId} as of ${tb.asOf} (${tb.currency})\n${table(rows)}`;
}

function section(title: string, lines: readonly StatementLine[], currency: string): string[][] {
  return [[title, '', ''], ...lines.filter((line) => line.amount !== 0).map((line) => [line.code, line.name, amount(line.amount, currency)])];
}

export function renderIncomeStatement(statement: IncomeStatement): string {
  const rows = [
    ...section('Income', statement.income, statement.currency),
    ['', 'Total income', amount(statement.totalIncome, statement.currency)],
    ...section('Expenses', statement.expenses, statement.currency),
    ['', 'Total expenses', amount(statement.totalExpenses, statement.currency)],
    ['', 'Net income', amount(statement.netIncome, statement.currency)],
  ];
  return `Income statement ${statement.entityId} ${statement.from} to ${statement.to} (${statement.currency})\n${table(rows)}`;
}

export function renderBalanceSheet(sheet: BalanceSheet): string {
  const rows = [
    ...section('Assets', sheet.assets, sheet.currency),
    ['', 'Total assets', amount(sheet.totalAssets, sheet.currency)],
    ...section('Liabilities', sheet.liabilities, sheet.currency),
    ...section('Equity', sheet.equity, sheet.currency),
    ['', 'Earnings not yet closed', amount(sheet.earnings, sheet.currency)],
    ['', 'Total liabilities and equity', amount(sheet.totalLiabilitiesAndEquity, sheet.currency)],
  ];
  return `Balance sheet ${sheet.entityId} as of ${sheet.asOf} (${sheet.currency})\n${table(rows)}`;
}
