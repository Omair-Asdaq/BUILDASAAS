import type { Chart } from './accounts.js';
import { assertDay } from './calendar.js';
import { LedgerError } from './errors.js';
import { isPositive, money } from './money.js';
import type { Money } from './money.js';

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
}

export interface Entry {
  id: string;
  date: string;
  memo: string;
  lines: Line[];
}

function lineFrom(input: LineInput, chart: Chart): Line {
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
  return { account: account.code, side: hasDebit ? 'debit' : 'credit', amount };
}

/** Debits equal credits, separately in every currency the lines use. */
export function assertBalanced(lines: readonly Line[]): void {
  const open = new Map<string, number>();
  for (const line of lines) {
    const signed = line.side === 'debit' ? line.amount.minor : -line.amount.minor;
    open.set(line.amount.currency, (open.get(line.amount.currency) ?? 0) + signed);
  }
  for (const [currency, difference] of open) {
    if (difference !== 0) {
      throw new LedgerError(
        'unbalanced',
        `debits and credits differ by ${String(difference)} minor units of ${currency}`,
      );
    }
  }
}

/** A validated entry: a real day, a memo, at least two lines on open accounts, balanced. */
export function buildEntry(id: string, input: EntryInput, chart: Chart): Entry {
  assertDay(input.date);
  const memo = input.memo.trim();
  if (memo === '') {
    throw new LedgerError('invalid_entry', 'an entry needs a memo');
  }
  if (input.lines.length < 2) {
    throw new LedgerError('invalid_entry', 'an entry has at least two lines');
  }
  const lines = input.lines.map((line) => lineFrom(line, chart));
  assertBalanced(lines);
  return { id, date: input.date, memo, lines };
}
