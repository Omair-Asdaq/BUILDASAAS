import type { AccountType } from '../accounts/account.js';
import type { IsoDate } from '../dates.js';
import type { Entity } from '../entities/entity.js';
import type { BalanceCalculator } from './balances.js';

export interface TrialBalanceRow {
  readonly code: string;
  readonly name: string;
  readonly type: AccountType;
  /** Functional minor units; at most one of the two is non-zero. */
  readonly debit: number;
  readonly credit: number;
}

export interface TrialBalance {
  readonly entityId: string;
  readonly asOf: IsoDate;
  readonly currency: string;
  readonly rows: readonly TrialBalanceRow[];
  readonly totalDebit: number;
  readonly totalCredit: number;
  readonly balanced: boolean;
}

/** Every account's functional balance as of a day, debit or credit, and whether the two columns agree. */
export function trialBalance(balances: BalanceCalculator, entity: Entity, asOf: IsoDate): TrialBalance {
  const rows: TrialBalanceRow[] = balances.all(entity.id, asOf).map((balance) => {
    const value = balance.functional.amount;
    return {
      code: balance.account.code,
      name: balance.account.name,
      type: balance.account.type,
      debit: value > 0 ? value : 0,
      credit: value < 0 ? -value : 0,
    };
  });
  const totalDebit = rows.reduce((sum, row) => sum + row.debit, 0);
  const totalCredit = rows.reduce((sum, row) => sum + row.credit, 0);
  return {
    entityId: entity.id,
    asOf,
    currency: entity.functionalCurrency,
    rows,
    totalDebit,
    totalCredit,
    balanced: totalDebit === totalCredit,
  };
}
