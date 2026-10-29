import type { ChartOfAccounts } from '../accounts/chart.js';
import type { BalanceCalculator } from '../balances/balances.js';
import { firstDay, lastDay, parsePeriod, periodsBetween, yearOf } from '../dates.js';
import type { PeriodId } from '../dates.js';
import { ensure } from '../errors.js';

export interface BudgetLine {
  readonly account: string;
  readonly period: PeriodId;
  /** Functional minor units, positive in the account's normal direction. */
  readonly amount: number;
}

export interface Variance {
  readonly account: string;
  readonly period: PeriodId;
  readonly budget: number;
  readonly actual: number;
  /** `actual - budget`, positive in the account's normal direction. */
  readonly variance: number;
  /** The variance as a share of the budget, `null` when the budget is zero. */
  readonly ratio: number | null;
}

/** Budgets per income or expense account and period, compared with what was posted. */
export class Budgets {
  private readonly lines = new Map<string, BudgetLine>();

  constructor(
    private readonly chart: ChartOfAccounts,
    private readonly balances: BalanceCalculator,
  ) {}

  set(entityId: string, account: string, period: PeriodId, amount: number): BudgetLine {
    const target = this.chart.get(entityId, account);
    ensure(target.type === 'income' || target.type === 'expense', 'invalid_account', `account ${account} cannot be budgeted`);
    ensure(Number.isSafeInteger(amount) && amount >= 0, 'invalid_amount', 'a budget is a whole, non-negative amount');
    const line: BudgetLine = { account, period: parsePeriod(period), amount };
    this.lines.set(`${entityId}|${account}|${period}`, line);
    return line;
  }

  get(entityId: string, account: string, period: PeriodId): number {
    return this.lines.get(`${entityId}|${account}|${period}`)?.amount ?? 0;
  }

  variance(entityId: string, account: string, period: PeriodId): Variance {
    const target = this.chart.get(entityId, account);
    const activity = this.balances.activity(entityId, account, firstDay(period), lastDay(period));
    const signed = activity.debit - activity.credit;
    const actual = target.type === 'income' ? -signed : signed;
    const budget = this.get(entityId, account, period);
    const variance = actual - budget;
    return { account, period, budget, actual, variance, ratio: budget === 0 ? null : variance / budget };
  }

  /** The variance summed from January to `period` of the same year. */
  yearToDate(entityId: string, account: string, period: PeriodId): Variance {
    const months = periodsBetween(`${yearOf(period)}-01`, period).map((month) => this.variance(entityId, account, month));
    const budget = months.reduce((sum, month) => sum + month.budget, 0);
    const actual = months.reduce((sum, month) => sum + month.actual, 0);
    const variance = actual - budget;
    return { account, period, budget, actual, variance, ratio: budget === 0 ? null : variance / budget };
  }

  /** Every budgeted account of the period, in code order. */
  report(entityId: string, period: PeriodId): Variance[] {
    return [...this.lines.entries()]
      .filter(([key, line]) => key.startsWith(`${entityId}|`) && line.period === period)
      .map(([, line]) => line.account)
      .sort()
      .map((account) => this.variance(entityId, account, period));
  }
}
