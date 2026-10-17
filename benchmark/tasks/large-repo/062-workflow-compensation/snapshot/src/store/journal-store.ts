import { WorkflowError } from '../errors.js';
import type { HistoryEvent, NewEvent } from '../runtime/history.js';
import type { WorkflowInstance } from '../runtime/instance.js';
import { fromRecord, toRecord } from './serialization.js';
import type { WorkflowStore } from './store.js';

/** One entry of the journal: an instance's new state, or an event of its history. */
export type JournalEntry = { readonly kind: 'instance'; readonly id: string; readonly record: string } | { readonly kind: 'event'; readonly event: HistoryEvent };

/**
 * A store kept as an append-only journal, the way a log-structured database keeps it: every save and every
 * event is a new entry, and reading replays the journal. `compact()` rewrites it with only the latest state
 * of each instance and its events, so it does not grow forever.
 */
export class JournalStore implements WorkflowStore {
  private journal: JournalEntry[] = [];

  constructor(entries: readonly JournalEntry[] = []) {
    this.journal = [...entries];
  }

  /** The journal itself, as it would be written to disk. */
  entries(): readonly JournalEntry[] {
    return this.journal;
  }

  private latest(): Map<string, string> {
    const latest = new Map<string, string>();
    for (const entry of this.journal) {
      if (entry.kind === 'instance') {
        latest.set(entry.id, entry.record);
      }
    }
    return latest;
  }

  save(instance: WorkflowInstance): void {
    const stored = this.latest().get(instance.id);
    if (stored !== undefined && fromRecord(stored).revision !== instance.revision) {
      throw new WorkflowError('invalid_record', `instance ${instance.id} was saved by someone else since it was read`);
    }
    instance.revision += 1;
    this.journal.push({ kind: 'instance', id: instance.id, record: toRecord(instance) });
  }

  load(id: string): WorkflowInstance {
    const instance = this.find(id);
    if (instance === undefined) {
      throw new WorkflowError('unknown_instance', `no instance ${id}`);
    }
    return instance;
  }

  find(id: string): WorkflowInstance | undefined {
    const record = this.latest().get(id);
    return record === undefined ? undefined : fromRecord(record);
  }

  list(): WorkflowInstance[] {
    return [...this.latest().values()].map(fromRecord).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id, 'en', { numeric: true }));
  }

  append(event: NewEvent): HistoryEvent {
    const seq = this.history(event.instanceId).length + 1;
    const stored: HistoryEvent = { ...event, seq, detail: JSON.parse(JSON.stringify(event.detail)) as HistoryEvent['detail'] };
    this.journal.push({ kind: 'event', event: stored });
    return stored;
  }

  history(id: string): HistoryEvent[] {
    return this.journal.flatMap((entry) => (entry.kind === 'event' && entry.event.instanceId === id ? [entry.event] : []));
  }

  byIdempotencyKey(key: string): string | undefined {
    return this.list().find((instance) => instance.idempotencyKey === key)?.id;
  }

  /** Keeps only each instance's latest state and every event; returns how many entries it dropped. */
  compact(): number {
    const before = this.journal.length;
    const latest = this.latest();
    const events = this.journal.filter((entry) => entry.kind === 'event');
    this.journal = [...[...latest.entries()].map(([id, record]) => ({ kind: 'instance' as const, id, record })), ...events];
    return before - this.journal.length;
  }
}
