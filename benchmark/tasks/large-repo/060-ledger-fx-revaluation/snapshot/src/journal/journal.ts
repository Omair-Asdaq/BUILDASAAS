import type { IsoDate, PeriodId } from '../dates.js';
import { LedgerError } from '../errors.js';
import type { JournalEntry, JournalLine } from './entry.js';

export interface PostedLine {
  readonly entry: JournalEntry;
  readonly line: JournalLine;
  readonly index: number;
}

/** Every posted entry, in posting order. Entries are added, never removed; only `reversedBy` is ever set. */
export class Journal {
  private readonly entries: JournalEntry[] = [];
  private readonly byId = new Map<string, JournalEntry>();

  add(entry: JournalEntry): void {
    this.entries.push(entry);
    this.byId.set(entry.id, entry);
  }

  get(id: string): JournalEntry {
    const entry = this.byId.get(id);
    if (entry === undefined) {
      throw new LedgerError('unknown_entry', `unknown entry '${id}'`);
    }
    return entry;
  }

  find(id: string): JournalEntry | undefined {
    return this.byId.get(id);
  }

  /** An entity's entries in posting order. */
  list(entityId: string): JournalEntry[] {
    return this.entries.filter((entry) => entry.entityId === entityId);
  }

  inPeriod(entityId: string, period: PeriodId): JournalEntry[] {
    return this.list(entityId).filter((entry) => entry.period === period);
  }

  /** Entries dated from `from` to `to`, both included. */
  between(entityId: string, from: IsoDate, to: IsoDate): JournalEntry[] {
    return this.list(entityId).filter((entry) => entry.date >= from && entry.date <= to);
  }

  byReference(entityId: string, reference: string): JournalEntry | undefined {
    return this.list(entityId).find((entry) => entry.reference === reference);
  }

  /** Every line posted to an account, dated on or before `until` when given, in posting order. */
  linesFor(entityId: string, account: string, until?: IsoDate): PostedLine[] {
    const out: PostedLine[] = [];
    for (const entry of this.list(entityId)) {
      if (until !== undefined && entry.date > until) {
        continue;
      }
      entry.lines.forEach((line, index) => {
        if (line.account === account) {
          out.push({ entry, line, index });
        }
      });
    }
    return out;
  }

  markReversed(id: string, by: string): void {
    this.get(id).reversedBy = by;
  }

  get size(): number {
    return this.entries.length;
  }
}
