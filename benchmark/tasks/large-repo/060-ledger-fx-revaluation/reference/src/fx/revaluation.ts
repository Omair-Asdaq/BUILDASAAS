import type { Account } from '../accounts/account.js';
import type { ChartOfAccounts } from '../accounts/chart.js';
import type { BalanceCalculator } from '../balances/balances.js';
import { lastDay } from '../dates.js';
import type { IsoDate, PeriodId } from '../dates.js';
import type { Entity } from '../entities/entity.js';
import { ensure } from '../errors.js';
import type { JournalLine } from '../journal/entry.js';
import type { PreparedEntry } from '../journal/posting.js';
import { money } from '../money.js';
import { convert } from './convert.js';
import type { RateTable } from './rates.js';

/** One account a close revalues. Functional amounts are signed debit-positive, like balances. */
export interface RevaluedAccount {
  readonly code: string;
  readonly currency: string;
  /** The balance in the account's own currency on the period's last day. */
  readonly balance: number;
  /** Its functional balance before the revaluation. */
  readonly carrying: number;
  /** The balance converted at the closing rate. */
  readonly revalued: number;
  readonly difference: number;
  readonly rateDate: IsoDate;
}

export interface RevaluationPlan {
  readonly entityId: string;
  readonly period: PeriodId;
  readonly date: IsoDate;
  /** The accounts whose difference is not zero, in code order. */
  readonly accounts: readonly RevaluedAccount[];
  /** The FX line's functional amount, signed debit-positive: the opposite of the differences' total. */
  readonly net: number;
}

/**
 * What a close of `period` revalues: every monetary account in a currency other than the functional one
 * with a balance, at the latest rate on or before the period's last day. A missing rate is refused here,
 * before anything is posted.
 */
export function planRevaluation(
  chart: ChartOfAccounts,
  balances: BalanceCalculator,
  rates: RateTable,
  entity: Entity,
  period: PeriodId,
): RevaluationPlan {
  const date = lastDay(period);
  const accounts: RevaluedAccount[] = [];
  for (const account of chart.list(entity.id)) {
    if (!account.monetary || account.currency === entity.functionalCurrency) {
      continue;
    }
    const balance = balances.balance(entity.id, account.code, date);
    if (balance.amount.amount === 0) {
      continue;
    }
    const rate = rates.require(account.currency, entity.functionalCurrency, date);
    const revalued = convert(balance.amount, entity.functionalCurrency, rate.micros).amount;
    const difference = revalued - balance.functional.amount;
    if (difference !== 0) {
      accounts.push({
        code: account.code,
        currency: account.currency,
        balance: balance.amount.amount,
        carrying: balance.functional.amount,
        revalued,
        difference,
        rateDate: rate.date,
      });
    }
  }
  const total = accounts.reduce((sum, account) => sum + account.difference, 0);
  return { entityId: entity.id, period, date, accounts, net: total === 0 ? 0 : -total };
}

/** The one revaluation entry of a plan, or `null` when nothing moved. */
export function revaluationEntry(plan: RevaluationPlan, entity: Entity, fx: Account): PreparedEntry | null {
  if (plan.accounts.length === 0) {
    return null;
  }
  ensure(fx.currency === entity.functionalCurrency, 'currency_mismatch', `the FX account ${fx.code} must be in ${entity.functionalCurrency}`);
  const lines: JournalLine[] = plan.accounts.map((account) => ({
    account: account.code,
    side: account.difference > 0 ? 'debit' : 'credit',
    amount: money(0, account.currency),
    functional: money(Math.abs(account.difference), entity.functionalCurrency),
    memo: `FX revaluation at the ${account.rateDate} rate`,
  }));
  if (plan.net !== 0) {
    const value = money(Math.abs(plan.net), entity.functionalCurrency);
    lines.push({ account: fx.code, side: plan.net > 0 ? 'debit' : 'credit', amount: value, functional: value, memo: 'FX revaluation' });
  }
  return {
    entityId: entity.id,
    date: plan.date,
    memo: `FX revaluation ${plan.period}`,
    reference: null,
    kind: 'revaluation',
    lines,
    reverses: null,
  };
}
