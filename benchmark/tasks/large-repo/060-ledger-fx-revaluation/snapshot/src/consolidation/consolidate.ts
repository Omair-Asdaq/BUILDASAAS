import type { BalanceCalculator } from '../balances/balances.js';
import type { ChartOfAccounts } from '../accounts/chart.js';
import type { IsoDate } from '../dates.js';
import type { EntityRegistry } from '../entities/registry.js';
import { ensure } from '../errors.js';
import { convert } from '../fx/convert.js';
import type { RateTable } from '../fx/rates.js';
import { money } from '../money.js';

export interface ConsolidatedRow {
  readonly code: string;
  readonly name: string;
  /** Group-currency minor units, signed debit-positive. */
  readonly amount: number;
}

export interface Consolidation {
  readonly asOf: IsoDate;
  readonly currency: string;
  readonly entities: readonly string[];
  readonly rows: readonly ConsolidatedRow[];
  /** What translation left over: each entity's books balance, so this is the rounding of translating them. */
  readonly translationDifference: number;
}

/**
 * The group's balances in one currency: each entity's functional balances translated at that entity's
 * closing rate on `asOf` and summed by account code. Accounts with the same code are the same line of the
 * group chart; the name is the first entity's.
 */
export function consolidate(
  entities: EntityRegistry,
  chart: ChartOfAccounts,
  balances: BalanceCalculator,
  rates: RateTable,
  entityIds: readonly string[],
  currency: string,
  asOf: IsoDate,
): Consolidation {
  ensure(entityIds.length > 0, 'unknown_entity', 'consolidation needs at least one entity');
  const totals = new Map<string, { name: string; amount: number }>();
  let translationDifference = 0;
  for (const entityId of entityIds) {
    const entity = entities.get(entityId);
    const rate = rates.require(entity.functionalCurrency, currency, asOf);
    let translated = 0;
    for (const account of chart.list(entityId)) {
      const functional = balances.balance(entityId, account.code, asOf).functional;
      const value = convert(functional, currency, rate.micros).amount;
      translated += value;
      const current = totals.get(account.code);
      totals.set(account.code, {
        name: current?.name ?? account.name,
        amount: (current?.amount ?? 0) + value,
      });
    }
    // Every entity's books balance, so its translated total is zero but for rounding.
    translationDifference += translated;
  }
  const rows = [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, value]) => ({ code, name: value.name, amount: value.amount }));
  return { asOf, currency: money(0, currency).currency, entities: [...entityIds], rows, translationDifference };
}
