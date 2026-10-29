import { firstDay, nextPeriod } from '../dates.js';
import type { PeriodId } from '../dates.js';
import type { PeriodCalendar } from '../periods/calendar.js';
import { swapSides } from './entry.js';
import type { EntryKind, JournalEntry } from './entry.js';
import type { Journal } from './journal.js';
import type { PostingService } from './posting.js';

interface Waiting {
  readonly entryId: string;
  readonly kind: EntryKind;
  readonly memo: string;
}

export interface ScheduledReversalDeps {
  calendar: PeriodCalendar;
  journal: Journal;
  posting: PostingService;
}

function key(entityId: string, period: PeriodId): string {
  return `${entityId}|${period}`;
}

/**
 * Entries that undo themselves on the first day of the next period, with the same lines on the opposite
 * sides. The reversal is posted at once when that period is open, otherwise when it is opened
 * (`postPending`). Month-end accruals and FX revaluations both work this way.
 */
export class ScheduledReversals {
  private readonly pending = new Map<string, Waiting[]>();
  private readonly reversals = new Map<string, string>();

  constructor(private readonly deps: ScheduledReversalDeps) {}

  /** Schedules `entry`'s reversal; returns it when it was posted at once, `null` when it waits. */
  schedule(entry: JournalEntry, kind: EntryKind, memo: string): JournalEntry | null {
    const next = nextPeriod(entry.period);
    const waiting: Waiting = { entryId: entry.id, kind, memo };
    if (this.deps.calendar.isOpen(entry.entityId, next)) {
      return this.post(waiting);
    }
    const list = this.pending.get(key(entry.entityId, next)) ?? [];
    list.push(waiting);
    this.pending.set(key(entry.entityId, next), list);
    return null;
  }

  /** Posts every reversal waiting for `period`; called when the period is opened. */
  postPending(entityId: string, period: PeriodId): JournalEntry[] {
    const waiting = this.pending.get(key(entityId, period)) ?? [];
    this.pending.delete(key(entityId, period));
    return waiting.map((item) => this.post(item));
  }

  /** The entries whose reversal waits for `period`, optionally only those reversed as `kind`. */
  pendingFor(entityId: string, period: PeriodId, kind?: EntryKind): string[] {
    return (this.pending.get(key(entityId, period)) ?? [])
      .filter((item) => kind === undefined || item.kind === kind)
      .map((item) => item.entryId);
  }

  reversalOf(entryId: string): string | null {
    return this.reversals.get(entryId) ?? null;
  }

  /**
   * Stops a reversal from happening: one still waiting is dropped. Returns the reversal that was already
   * posted, if any, so the caller can undo it.
   */
  cancel(entryId: string): string | null {
    for (const [period, list] of this.pending) {
      const kept = list.filter((item) => item.entryId !== entryId);
      if (kept.length === 0) {
        this.pending.delete(period);
      } else if (kept.length !== list.length) {
        this.pending.set(period, kept);
      }
    }
    const posted = this.reversals.get(entryId) ?? null;
    this.reversals.delete(entryId);
    return posted;
  }

  private post(waiting: Waiting): JournalEntry {
    const entry = this.deps.journal.get(waiting.entryId);
    const reversal = this.deps.posting.postPrepared({
      entityId: entry.entityId,
      date: firstDay(nextPeriod(entry.period)),
      memo: waiting.memo,
      reference: null,
      kind: waiting.kind,
      lines: swapSides(entry.lines),
      reverses: null,
    });
    this.reversals.set(entry.id, reversal.id);
    return reversal;
  }
}
