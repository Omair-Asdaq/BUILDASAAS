import type { Chart } from './accounts.js';
import { assertDay } from './calendar.js';
import { LedgerError } from './errors.js';
import { isPositive, money } from './money.js';
import type { Money } from './money.js';
import type { RateTable } from './rates.js';

export type Side = 'debit' | 'credit';

/** A line as a caller writes it: minor units of its account's currency, on exactly one side. */
export interface LineInput {
  account: string;
  debit?: number;
  credit?: number;
}

export interface EntryInput {
  date: string;
  memo: string;
  lines: readonly LineInput[];
}

export interface Line {
  account: string;
  side: Side;
  /** In the account's currency. */
  amount: Money;
  /**
   * The amount in the ledger's functional currency, at the rate in force on the entry's date. Fixed when the
   * line is posted: a rate quoted later changes no posted line.
   */
  functional: Money;
}

export interface Entry {
  id: string;
  date: string;
  memo: string;
  lines: Line[];
}

/** How lines are valued in the functional currency as they are posted. */
export interface Valuation {
  functionalCurrency: string;
  rates: RateTable;
}

function lineFrom(input: LineInput, chart: Chart, date: string, valuation: Valuation): Line {
  const account = chart.get(input.account);
  const hasDebit = input.debit !== undefined;
  const hasCredit = input.credit !== undefined;
  if (hasDebit === hasCredit) {
    throw new LedgerError(
      'invalid_entry',
      `a line on ${input.account} has exactly one of a debit and a credit`,
    );
  }
  const amount = money(account.currency, (hasDebit ? input.debit : input.credit) ?? 0);
  if (!isPositive(amount)) {
    throw new LedgerError('invalid_amount', `a line's amount is positive (${input.account})`);
  }
  return {
    account: account.code,
    side: hasDebit ? 'debit' : 'credit',
    amount,
    functional: valuation.rates.convert(amount, valuation.functionalCurrency, date),
  };
}

/** Debits minus credits of the amounts `pick` reads. */
function difference(lines: readonly Line[], pick: (line: Line) => Money): number {
  let open = 0;
  for (const line of lines) {
    const minor = pick(line).minor;
    open += line.side === 'debit' ? minor : -minor;
  }
  return open;
}

/**
 * An entry balances in the functional currency: its functional debits equal its functional credits. An entry
 * whose lines are all in one currency must balance in that currency as well.
 */
export function assertBalanced(lines: readonly Line[]): void {
  const currencies = [...new Set(lines.map((line) => line.amount.currency))];
  if (currencies.length === 1) {
    const inCurrency = difference(lines, (line) => line.amount);
    if (inCurrency !== 0) {
      throw new LedgerError(
        'unbalanced',
        `debits and credits differ by ${String(inCurrency)} minor units of ${currencies[0] ?? ''}`,
      );
    }
  }
  const functional = difference(lines, (line) => line.functional);
  if (functional !== 0) {
    throw new LedgerError(
      'unbalanced',
      `functional debits and credits differ by ${String(functional)} minor units`,
    );
  }
}

/** A validated entry: a real day, a memo, at least two lines on open accounts, valued and balanced. */
export function buildEntry(
  id: string,
  input: EntryInput,
  chart: Chart,
  valuation: Valuation,
): Entry {
  assertDay(input.date);
  const memo = input.memo.trim();
  if (memo === '') {
    throw new LedgerError('invalid_entry', 'an entry needs a memo');
  }
  if (input.lines.length < 2) {
    throw new LedgerError('invalid_entry', 'an entry has at least two lines');
  }
  const lines = input.lines.map((line) => lineFrom(line, chart, input.date, valuation));
  assertBalanced(lines);
  return { id, date: input.date, memo, lines };
}
