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
}

export interface TrialBalance {
  /** One row per open account, by code. */
  rows: TrialBalanceRow[];
  /** Per currency: the debits and the credits of the rows in it. */
  totals: Record<string, { debit: Money; credit: Money }>;
}

export function trialBalance(ledger: Ledger): TrialBalance {
  const rows: TrialBalanceRow[] = ledger.chart.all().map((account) => ({
    account: account.code,
    name: account.name,
    kind: account.kind,
    currency: account.currency,
    debit: zero(account.currency),
    credit: zero(account.currency),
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
      } else {
        row.credit = add(row.credit, line.amount);
      }
    }
  }
  const totals: TrialBalance['totals'] = {};
  for (const row of rows) {
    const total = totals[row.currency] ?? { debit: zero(row.currency), credit: zero(row.currency) };
    totals[row.currency] = { debit: add(total.debit, row.debit), credit: add(total.credit, row.credit) };
  }
  return { rows, totals };
}

/**
 * An account's balance in the functional currency at the rate in force on `day`. A translation for a report,
 * not a posting: nothing in the journal changes.
 */
export function translatedBalance(ledger: Ledger, code: string, day: string): Money {
  return ledger.rates.convert(ledger.balance(code), ledger.functionalCurrency, day);
}
