import type { ChartOfAccounts } from '../accounts/chart.js';
import { parseDate } from '../dates.js';
import type { IsoDate } from '../dates.js';
import type { Entity } from '../entities/entity.js';
import { ensure } from '../errors.js';
import { signedFunctional } from '../journal/entry.js';
import type { JournalEntry } from '../journal/entry.js';
import type { Journal } from '../journal/journal.js';
import { total } from './statement-line.js';
import type { StatementLine } from './statement-line.js';

export interface IncomeStatement {
  readonly entityId: string;
  readonly from: IsoDate;
  readonly to: IsoDate;
  readonly currency: string;
  readonly income: readonly StatementLine[];
  readonly expenses: readonly StatementLine[];
  readonly totalIncome: number;
  readonly totalExpenses: number;
  readonly netIncome: number;
}

/**
 * Whether an entry is part of the year-end close rather than of the year's results: the closing entry
 * itself, and the reversal of one (posted when a year-end period is reopened). Leaving them in would show
 * every year that has been closed with no income and no expense.
 */
export function isClosingActivity(entry: JournalEntry, journal: Journal): boolean {
  if (entry.kind === 'closing') {
    return true;
  }
  return entry.kind === 'reversal' && entry.reverses !== null && journal.find(entry.reverses)?.kind === 'closing';
}

/** Income and expense from entries dated `from` to `to`, in the functional currency; every account listed. */
export function incomeStatement(
  chart: ChartOfAccounts,
  journal: Journal,
  entity: Entity,
  from: IsoDate,
  to: IsoDate,
): IncomeStatement {
  ensure(parseDate(from) <= parseDate(to), 'invalid_date', `${from} is after ${to}`);
  const signed = new Map<string, number>();
  for (const entry of journal.between(entity.id, from, to)) {
    if (isClosingActivity(entry, journal)) {
      continue;
    }
    for (const line of entry.lines) {
      signed.set(line.account, (signed.get(line.account) ?? 0) + signedFunctional(line));
    }
  }
  const income: StatementLine[] = [];
  const expenses: StatementLine[] = [];
  for (const account of chart.list(entity.id)) {
    const value = signed.get(account.code) ?? 0;
    if (account.type === 'income') {
      income.push({ code: account.code, name: account.name, amount: value === 0 ? 0 : -value });
    } else if (account.type === 'expense') {
      expenses.push({ code: account.code, name: account.name, amount: value });
    }
  }
  const totalIncome = total(income);
  const totalExpenses = total(expenses);
  return {
    entityId: entity.id,
    from,
    to,
    currency: entity.functionalCurrency,
    income,
    expenses,
    totalIncome,
    totalExpenses,
    netIncome: totalIncome - totalExpenses,
  };
}
