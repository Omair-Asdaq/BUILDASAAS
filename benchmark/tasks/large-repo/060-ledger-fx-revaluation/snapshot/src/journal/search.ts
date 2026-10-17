import type { IsoDate } from '../dates.js';
import type { EntryKind, JournalEntry } from './entry.js';
import type { Journal } from './journal.js';

export interface EntryQuery {
  /** Matched case-insensitively against the entry's memo, its reference and its lines' memos. */
  text?: string;
  /** Entries with at least one line on this account. */
  account?: string;
  /** Bounds on the entry's functional debit total, both included. */
  minAmount?: number;
  maxAmount?: number;
  from?: IsoDate;
  to?: IsoDate;
  kinds?: readonly EntryKind[];
}

function debitTotal(entry: JournalEntry): number {
  return entry.lines.filter((line) => line.side === 'debit').reduce((sum, line) => sum + line.functional.amount, 0);
}

function mentions(entry: JournalEntry, text: string): boolean {
  const needle = text.toLowerCase();
  const haystacks = [entry.memo, entry.reference ?? '', ...entry.lines.map((line) => line.memo ?? '')];
  return haystacks.some((haystack) => haystack.toLowerCase().includes(needle));
}

/** The entity's entries that satisfy every condition given, in posting order. */
export function searchEntries(journal: Journal, entityId: string, query: EntryQuery): JournalEntry[] {
  return journal.list(entityId).filter((entry) => {
    if (query.text !== undefined && query.text.trim() !== '' && !mentions(entry, query.text.trim())) {
      return false;
    }
    if (query.account !== undefined && !entry.lines.some((line) => line.account === query.account)) {
      return false;
    }
    const amount = debitTotal(entry);
    if (query.minAmount !== undefined && amount < query.minAmount) {
      return false;
    }
    if (query.maxAmount !== undefined && amount > query.maxAmount) {
      return false;
    }
    if (query.from !== undefined && entry.date < query.from) {
      return false;
    }
    if (query.to !== undefined && entry.date > query.to) {
      return false;
    }
    return query.kinds === undefined || query.kinds.includes(entry.kind);
  });
}
