import { opposite } from '../accounts/account.js';
import type { Side } from '../accounts/account.js';
import type { IsoDate, PeriodId } from '../dates.js';
import { LedgerError, ensure } from '../errors.js';
import type { Money } from '../money.js';

/** Why an entry exists. Only `standard` and `import` entries are written by people. */
export type EntryKind =
  | 'standard'
  | 'import'
  | 'reversal'
  | 'closing'
  | 'accrual'
  | 'accrual-reversal'
  | 'depreciation'
  | 'revaluation'
  | 'revaluation-reversal';

export interface JournalLine {
  readonly account: string;
  readonly side: Side;
  /** In the account's currency. */
  readonly amount: Money;
  /** The same line's value in the entity's functional currency. */
  readonly functional: Money;
  readonly memo: string | null;
}

export interface JournalEntry {
  readonly id: string;
  readonly entityId: string;
  readonly date: IsoDate;
  readonly period: PeriodId;
  readonly memo: string;
  readonly reference: string | null;
  readonly kind: EntryKind;
  readonly lines: readonly JournalLine[];
  /** The entry this one reverses, for a reversal. */
  readonly reverses: string | null;
  /** The entry that reversed this one, once one has. */
  reversedBy: string | null;
  /** The order the entry was posted in, across the whole ledger. */
  readonly seq: number;
}

/** One line as a caller writes it: exactly one of `debit` and `credit`, in the account's minor units. */
export interface LineInput {
  account: string;
  debit?: number;
  credit?: number;
  /** The functional value, for a line on a foreign-currency account; converted at the day's rate when absent. */
  functional?: number;
  memo?: string;
}

export interface EntryInput {
  entityId: string;
  date: IsoDate;
  memo?: string;
  reference?: string;
  lines: LineInput[];
}

/** The side and amount a line input states, refusing anything but exactly one positive integer. */
export function sideOf(input: LineInput): { side: Side; amount: number } {
  const hasDebit = input.debit !== undefined && input.debit !== 0;
  const hasCredit = input.credit !== undefined && input.credit !== 0;
  if (hasDebit === hasCredit) {
    throw new LedgerError('invalid_line', `a line on ${input.account} needs exactly one of debit and credit`);
  }
  const amount = (hasDebit ? input.debit : input.credit) as number;
  ensure(
    Number.isSafeInteger(amount) && amount > 0,
    'invalid_line',
    `a line on ${input.account} needs a positive whole number of minor units (got ${amount})`,
  );
  return { side: hasDebit ? 'debit' : 'credit', amount };
}

/** A line's amount (or functional value) signed debit-positive. */
export function signedAmount(line: JournalLine): number {
  return line.side === 'debit' ? line.amount.amount : -line.amount.amount;
}

export function signedFunctional(line: JournalLine): number {
  return line.side === 'debit' ? line.functional.amount : -line.functional.amount;
}

/** The functional totals of the debit lines and of the credit lines. */
export function functionalTotals(lines: readonly JournalLine[]): { debit: number; credit: number } {
  let debit = 0;
  let credit = 0;
  for (const line of lines) {
    if (line.side === 'debit') {
      debit += line.functional.amount;
    } else {
      credit += line.functional.amount;
    }
  }
  return { debit, credit };
}

export function assertBalanced(lines: readonly JournalLine[], context: string): void {
  ensure(lines.length >= 2, 'empty_entry', `${context} needs at least two lines`);
  const { debit, credit } = functionalTotals(lines);
  ensure(
    debit === credit,
    'unbalanced_entry',
    `${context} does not balance in the functional currency: debits ${debit}, credits ${credit}`,
  );
}

/** The same lines on the opposite sides: what a reversal posts. */
export function swapSides(lines: readonly JournalLine[]): JournalLine[] {
  return lines.map((line) => ({ ...line, side: opposite(line.side) }));
}
