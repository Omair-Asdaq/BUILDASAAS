import type { Account } from '../accounts/account.js';
import type { ChartOfAccounts } from '../accounts/chart.js';
import type { IsoDate } from '../dates.js';
import type { EntityRegistry } from '../entities/registry.js';
import { signedAmount, signedFunctional } from '../journal/entry.js';
import type { Journal } from '../journal/journal.js';
import { money } from '../money.js';
import type { Money } from '../money.js';

/** An account's balance, signed debit-positive, in its own currency and in the functional currency. */
export interface AccountBalance {
  readonly account: Account;
  readonly amount: Money;
  readonly functional: Money;
}

export interface Activity {
  readonly debit: number;
  readonly credit: number;
}

/** Balances are computed from the journal every time: there is no cached total to drift. */
export class BalanceCalculator {
  constructor(
    private readonly entities: EntityRegistry,
    private readonly chart: ChartOfAccounts,
    private readonly journal: Journal,
  ) {}

  /** The balance from every line dated on or before `asOf` (every line when `asOf` is not given). */
  balance(entityId: string, code: string, asOf?: IsoDate): AccountBalance {
    const entity = this.entities.get(entityId);
    const account = this.chart.get(entityId, code);
    let amount = 0;
    let functional = 0;
    for (const { line } of this.journal.linesFor(entityId, code, asOf)) {
      amount += signedAmount(line);
      functional += signedFunctional(line);
    }
    return {
      account,
      amount: money(amount, account.currency),
      functional: money(functional, entity.functionalCurrency),
    };
  }

  /** Every account of the entity, in code order, zero balances included. */
  all(entityId: string, asOf?: IsoDate): AccountBalance[] {
    return this.chart.list(entityId).map((account) => this.balance(entityId, account.code, asOf));
  }

  /** The functional balance of an account and every account below it in the chart. */
  rollup(entityId: string, code: string, asOf?: IsoDate): Money {
    const entity = this.entities.get(entityId);
    const total = this.chart
      .subtree(entityId, code)
      .reduce((sum, account) => sum + this.balance(entityId, account.code, asOf).functional.amount, 0);
    return money(total, entity.functionalCurrency);
  }

  /** The functional debits and credits posted to an account by entries dated from `from` to `to`. */
  activity(entityId: string, code: string, from: IsoDate, to: IsoDate): Activity {
    this.chart.get(entityId, code);
    let debit = 0;
    let credit = 0;
    for (const entry of this.journal.between(entityId, from, to)) {
      for (const line of entry.lines) {
        if (line.account !== code) {
          continue;
        }
        if (line.side === 'debit') {
          debit += line.functional.amount;
        } else {
          credit += line.functional.amount;
        }
      }
    }
    return { debit, credit };
  }
}
