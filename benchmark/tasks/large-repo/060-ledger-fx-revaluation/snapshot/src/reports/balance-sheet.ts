import type { ChartOfAccounts } from '../accounts/chart.js';
import type { BalanceCalculator } from '../balances/balances.js';
import type { IsoDate } from '../dates.js';
import type { Entity } from '../entities/entity.js';
import { total } from './statement-line.js';
import type { StatementLine } from './statement-line.js';

export interface BalanceSheet {
  readonly entityId: string;
  readonly asOf: IsoDate;
  readonly currency: string;
  readonly assets: readonly StatementLine[];
  readonly liabilities: readonly StatementLine[];
  readonly equity: readonly StatementLine[];
  /** Income less expense not yet closed into retained earnings. */
  readonly earnings: number;
  readonly totalAssets: number;
  readonly totalLiabilitiesAndEquity: number;
  readonly balanced: boolean;
}

/** Functional balances as of a day. Assets are debit-positive; liabilities and equity credit-positive. */
export function balanceSheet(
  chart: ChartOfAccounts,
  balances: BalanceCalculator,
  entity: Entity,
  asOf: IsoDate,
): BalanceSheet {
  const assets: StatementLine[] = [];
  const liabilities: StatementLine[] = [];
  const equity: StatementLine[] = [];
  let unclosed = 0;
  for (const account of chart.list(entity.id)) {
    const value = balances.balance(entity.id, account.code, asOf).functional.amount;
    const credit = value === 0 ? 0 : -value;
    switch (account.type) {
      case 'asset':
        assets.push({ code: account.code, name: account.name, amount: value });
        break;
      case 'liability':
        liabilities.push({ code: account.code, name: account.name, amount: credit });
        break;
      case 'equity':
        equity.push({ code: account.code, name: account.name, amount: credit });
        break;
      default:
        unclosed += value;
    }
  }
  const earnings = unclosed === 0 ? 0 : -unclosed;
  const totalAssets = total(assets);
  const totalLiabilitiesAndEquity = total(liabilities) + total(equity) + earnings;
  return {
    entityId: entity.id,
    asOf,
    currency: entity.functionalCurrency,
    assets,
    liabilities,
    equity,
    earnings,
    totalAssets,
    totalLiabilitiesAndEquity,
    balanced: totalAssets === totalLiabilitiesAndEquity,
  };
}
