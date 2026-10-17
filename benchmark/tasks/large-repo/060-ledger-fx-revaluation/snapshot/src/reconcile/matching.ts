import { daysBetween } from '../dates.js';
import type { IsoDate } from '../dates.js';

/** One line of a bank statement: a deposit is positive, a withdrawal negative, in the account's minor units. */
export interface BankStatementLine {
  readonly date: IsoDate;
  readonly amount: number;
  readonly description: string;
  readonly reference?: string;
}

/** One ledger line on the bank account, signed debit-positive in the account's currency. */
export interface LedgerItem {
  readonly entryId: string;
  readonly lineIndex: number;
  readonly date: IsoDate;
  readonly amount: number;
  readonly reference: string | null;
}

export interface Match {
  readonly statement: number;
  readonly item: LedgerItem;
  readonly rule: 'reference' | 'amount-date';
}

export interface MatchResult {
  readonly matches: readonly Match[];
  readonly unmatchedStatement: readonly number[];
  readonly unmatchedLedger: readonly LedgerItem[];
}

/**
 * Pairs statement lines with ledger lines, each at most once. First by reference and amount; then by amount
 * with the dates at most `windowDays` apart, the closest date winning and, on a tie, the earliest posted line.
 * A ledger line that moves no units of the account's currency never appears on a statement and is skipped.
 */
export function matchStatement(
  lines: readonly BankStatementLine[],
  items: readonly LedgerItem[],
  windowDays = 3,
): MatchResult {
  const open = items.filter((item) => item.amount !== 0);
  const used = new Set<LedgerItem>();
  const matches: Match[] = [];
  const unmatched = new Set(lines.map((_, index) => index));

  lines.forEach((line, index) => {
    if (line.reference === undefined) {
      return;
    }
    const item = open.find((candidate) => !used.has(candidate) && candidate.reference === line.reference && candidate.amount === line.amount);
    if (item !== undefined) {
      used.add(item);
      unmatched.delete(index);
      matches.push({ statement: index, item, rule: 'reference' });
    }
  });

  lines.forEach((line, index) => {
    if (!unmatched.has(index)) {
      return;
    }
    let best: LedgerItem | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const candidate of open) {
      if (used.has(candidate) || candidate.amount !== line.amount) {
        continue;
      }
      const distance = Math.abs(daysBetween(candidate.date, line.date));
      if (distance <= windowDays && distance < bestDistance) {
        best = candidate;
        bestDistance = distance;
      }
    }
    if (best !== undefined) {
      used.add(best);
      unmatched.delete(index);
      matches.push({ statement: index, item: best, rule: 'amount-date' });
    }
  });

  return {
    matches: matches.sort((a, b) => a.statement - b.statement),
    unmatchedStatement: [...unmatched].sort((a, b) => a - b),
    unmatchedLedger: open.filter((item) => !used.has(item)),
  };
}
