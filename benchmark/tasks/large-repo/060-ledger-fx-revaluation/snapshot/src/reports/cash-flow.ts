import type { Account } from '../accounts/account.js';
import type { ChartOfAccounts } from '../accounts/chart.js';
import type { BalanceCalculator } from '../balances/balances.js';
import { addDays, parseDate } from '../dates.js';
import type { IsoDate } from '../dates.js';
import type { Entity } from '../entities/entity.js';
import { ensure } from '../errors.js';
import type { Journal } from '../journal/journal.js';
import { incomeStatement } from './income-statement.js';

export type CashFlowSection = 'operating' | 'investing' | 'financing';

export interface CashFlowItem {
  readonly code: string;
  readonly name: string;
  readonly section: CashFlowSection;
  /** Functional minor units: positive when the account's movement brought cash in. */
  readonly amount: number;
}

export interface CashFlowStatement {
  readonly entityId: string;
  readonly from: IsoDate;
  readonly to: IsoDate;
  readonly currency: string;
  readonly netIncome: number;
  readonly items: readonly CashFlowItem[];
  readonly operating: number;
  readonly investing: number;
  readonly financing: number;
  readonly openingCash: number;
  readonly closingCash: number;
  /** Whether the three sections add up to the change in cash, as they must. */
  readonly reconciles: boolean;
}

export interface CashFlowOptions {
  /** The cash accounts: their movement is what the statement explains. */
  cashAccounts: readonly string[];
  /** The retained earnings account, whose closing entries are already in net income. */
  retainedEarnings: string;
}

/**
 * Where an account's movement goes, by the group's numbering: 1200–1499 and 2000–2499 are working capital
 * (operating), 1500–1999 long-lived assets (investing, except accumulated depreciation, a non-cash add-back),
 * 2500–2999 and equity financing.
 */
export function sectionOf(account: Account): CashFlowSection | null {
  const code = Number(account.code);
  if (account.type === 'income' || account.type === 'expense') {
    return null;
  }
  if (/depreciation/i.test(account.name)) {
    return 'operating';
  }
  if (account.type === 'asset') {
    return code >= 1500 ? 'investing' : 'operating';
  }
  if (account.type === 'liability') {
    return code >= 2500 ? 'financing' : 'operating';
  }
  return 'financing';
}

/** The indirect method: net income, adjusted by every balance-sheet movement that was not cash. */
export function cashFlow(
  chart: ChartOfAccounts,
  balances: BalanceCalculator,
  journal: Journal,
  entity: Entity,
  from: IsoDate,
  to: IsoDate,
  options: CashFlowOptions,
): CashFlowStatement {
  ensure(parseDate(from) <= parseDate(to), 'invalid_date', `${from} is after ${to}`);
  const before = addDays(from, -1);
  const cash = new Set(options.cashAccounts.flatMap((code) => chart.subtree(entity.id, code).map((account) => account.code)));
  const change = (code: string): number =>
    balances.balance(entity.id, code, to).functional.amount - balances.balance(entity.id, code, before).functional.amount;
  const netIncome = incomeStatement(chart, journal, entity, from, to).netIncome;
  const items: CashFlowItem[] = [];
  let openingCash = 0;
  let closingCash = 0;
  for (const account of chart.list(entity.id)) {
    if (cash.has(account.code)) {
      openingCash += balances.balance(entity.id, account.code, before).functional.amount;
      closingCash += balances.balance(entity.id, account.code, to).functional.amount;
      continue;
    }
    if (account.code === options.retainedEarnings) {
      continue;
    }
    const section = sectionOf(account);
    if (section === null) {
      continue;
    }
    const moved = change(account.code);
    if (moved !== 0) {
      items.push({ code: account.code, name: account.name, section, amount: -moved });
    }
  }
  const totalOf = (section: CashFlowSection): number =>
    items.filter((item) => item.section === section).reduce((sum, item) => sum + item.amount, 0);
  const operating = netIncome + totalOf('operating');
  const investing = totalOf('investing');
  const financing = totalOf('financing');
  return {
    entityId: entity.id,
    from,
    to,
    currency: entity.functionalCurrency,
    netIncome,
    items,
    operating,
    investing,
    financing,
    openingCash,
    closingCash,
    reconciles: operating + investing + financing === closingCash - openingCash,
  };
}
