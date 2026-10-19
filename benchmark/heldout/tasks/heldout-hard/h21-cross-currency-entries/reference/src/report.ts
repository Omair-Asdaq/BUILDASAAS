import type { AccountKind } from './accounts.js';
import type { Ledger } from './ledger.js';
import { add, zero } from './money.js';
import type { Money } from './money.js';

export interface TrialBalanceRow {
  account: string;
  name: string;
  kind: AccountKind;
  currency: string;
  /** Every debit posted to the account, in its currency. */
  debit: Money;
  /** Every credit posted to the account, in its currency. */
  credit: Money;
  /** The same debits and credits, at their functional amounts as posted. */
  functional: { debit: Money; credit: Money };
}

export interface TrialBalance {
  /** One row per open account, by code. */
  rows: TrialBalanceRow[];
  /** Per currency: the debits and the credits of the rows in it. */
  totals: Record<string, { debit: Money; credit: Money }>;
  /** Every row's functional debits and credits. They are equal. */
  functionalTotals: { debit: Money; credit: Money };
}

export function trialBalance(ledger: Ledger): TrialBalance {
  const functional = ledger.functionalCurrency;
  const rows: TrialBalanceRow[] = ledger.chart.all().map((account) => ({
    account: account.code,
    name: account.name,
    kind: account.kind,
    currency: account.currency,
    debit: zero(account.currency),
    credit: zero(account.currency),
    functional: { debit: zero(functional), credit: zero(functional) },
  }));
  const byCode = new Map(rows.map((row) => [row.account, row]));
  for (const entry of ledger.entries()) {
    for (const line of entry.lines) {
      const row = byCode.get(line.account);
      if (row === undefined) {
        continue;
      }
      if (line.side === 'debit') {
        row.debit = add(row.debit, line.amount);
        row.functional = { ...row.functional, debit: add(row.functional.debit, line.functional) };
      } else {
        row.credit = add(row.credit, line.amount);
        row.functional = { ...row.functional, credit: add(row.functional.credit, line.functional) };
      }
    }
  }
  const totals: TrialBalance['totals'] = {};
  let functionalTotals = { debit: zero(functional), credit: zero(functional) };
  for (const row of rows) {
    const total = totals[row.currency] ?? { debit: zero(row.currency), credit: zero(row.currency) };
    totals[row.currency] = { debit: add(total.debit, row.debit), credit: add(total.credit, row.credit) };
    functionalTotals = {
      debit: add(functionalTotals.debit, row.functional.debit),
      credit: add(functionalTotals.credit, row.functional.credit),
    };
  }
  return { rows, totals, functionalTotals };
}

/**
 * An account's balance in the functional currency at the rate in force on `day`. A translation for a report,
 * not a posting: nothing in the journal changes.
 */
export function translatedBalance(ledger: Ledger, code: string, day: string): Money {
  return ledger.rates.convert(ledger.balance(code), ledger.functionalCurrency, day);
}
