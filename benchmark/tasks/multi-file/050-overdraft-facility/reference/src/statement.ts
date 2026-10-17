import { dayOf } from './clock.js';
import type { StoredEvent } from './events.js';
import { balanceEffect } from './events.js';
import { formatMinor } from './money.js';

export interface StatementLine {
  readonly day: string;
  readonly description: string;
  /** Signed: money in is positive, money out negative. */
  readonly amount: number;
  /** The balance after this line. */
  readonly balance: number;
  /** Whether that balance is below zero. */
  readonly overdrawn: boolean;
}

function describe(stored: StoredEvent): string {
  const { event } = stored;
  switch (event.type) {
    case 'deposited':
      return `Deposit ${event.reference}`;
    case 'withdrew':
      return `Withdrawal ${event.reference}`;
    case 'transferred_out':
      return `Transfer to ${event.to}`;
    case 'transferred_in':
      return `Transfer from ${event.from}`;
    default:
      return event.type;
  }
}

/** One line per event that moved money, oldest first, with the running balance. */
export function statementOf(events: readonly StoredEvent[]): StatementLine[] {
  const lines: StatementLine[] = [];
  let balance = 0;
  for (const stored of events) {
    const amount = balanceEffect(stored.event);
    if (amount === 0) {
      continue;
    }
    balance += amount;
    lines.push({ day: dayOf(stored.event.at), description: describe(stored), amount, balance, overdrawn: balance < 0 });
  }
  return lines;
}

/**
 * `2026-03-14  Deposit inv-7                    100.00      100.00`, one row per line; a line that leaves
 * the balance below zero ends with `  OD`.
 */
export function renderStatement(lines: readonly StatementLine[]): string {
  return lines
    .map(
      (line) =>
        `${line.day}  ${line.description.padEnd(28)}${formatMinor(line.amount).padStart(12)}${formatMinor(line.balance).padStart(12)}` +
        (line.overdrawn ? '  OD' : ''),
    )
    .join('\n');
}
