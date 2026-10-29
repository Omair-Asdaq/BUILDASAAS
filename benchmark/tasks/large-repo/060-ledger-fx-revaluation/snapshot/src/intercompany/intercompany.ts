import type { BalanceCalculator } from '../balances/balances.js';
import type { ChartOfAccounts } from '../accounts/chart.js';
import type { IsoDate } from '../dates.js';
import type { EntityRegistry } from '../entities/registry.js';
import { ensure } from '../errors.js';
import { convert } from '../fx/convert.js';
import type { RateTable } from '../fx/rates.js';

/** A receivable in one entity that should equal a payable in another. */
export interface IntercompanyPair {
  readonly receivableEntity: string;
  readonly receivableAccount: string;
  readonly payableEntity: string;
  readonly payableAccount: string;
}

export interface IntercompanyCheck {
  readonly pair: IntercompanyPair;
  /** Both sides in the receivable account's currency, receivable debit-positive, payable credit-positive. */
  readonly receivable: number;
  readonly payable: number;
  readonly difference: number;
  readonly agrees: boolean;
}

/** Whether each intercompany receivable and its payable agree, in the receivable account's currency. */
export class IntercompanyMatcher {
  private readonly pairs: IntercompanyPair[] = [];

  constructor(
    private readonly entities: EntityRegistry,
    private readonly chart: ChartOfAccounts,
    private readonly balances: BalanceCalculator,
    private readonly rates: RateTable,
  ) {}

  register(pair: IntercompanyPair): IntercompanyPair {
    this.entities.get(pair.receivableEntity);
    this.entities.get(pair.payableEntity);
    ensure(pair.receivableEntity !== pair.payableEntity, 'invalid_account', 'an intercompany pair needs two entities');
    const receivable = this.chart.get(pair.receivableEntity, pair.receivableAccount);
    const payable = this.chart.get(pair.payableEntity, pair.payableAccount);
    ensure(receivable.type === 'asset', 'invalid_account', `${pair.receivableAccount} is not an asset account`);
    ensure(payable.type === 'liability', 'invalid_account', `${pair.payableAccount} is not a liability account`);
    this.pairs.push(pair);
    return pair;
  }

  check(asOf: IsoDate): IntercompanyCheck[] {
    return this.pairs.map((pair) => {
      const receivable = this.balances.balance(pair.receivableEntity, pair.receivableAccount, asOf).amount;
      const payableBalance = this.balances.balance(pair.payableEntity, pair.payableAccount, asOf).amount;
      const payableValue = { amount: -payableBalance.amount, currency: payableBalance.currency };
      const payable =
        payableValue.currency === receivable.currency
          ? payableValue.amount
          : convert(payableValue, receivable.currency, this.rates.require(payableValue.currency, receivable.currency, asOf).micros).amount;
      const difference = receivable.amount - payable;
      return { pair, receivable: receivable.amount, payable, difference, agrees: difference === 0 };
    });
  }
}
