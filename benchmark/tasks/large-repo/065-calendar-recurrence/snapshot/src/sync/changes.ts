import type { Calendar, CalendarChange } from '../model/calendar.js';

export interface ChangeEntry extends CalendarChange {
  readonly seq: number;
}

/**
 * A sync log for a calendar: every change numbered, so a client can ask for what changed since the token it
 * last saw (as CalDAV sync tokens do). A token older than the log keeps is refused, and the client resyncs.
 */
export class ChangeLog {
  private readonly entries: ChangeEntry[] = [];
  private seq = 0;

  constructor(
    calendar: Calendar,
    private readonly keep = 10_000,
  ) {
    calendar.onChange((change) => {
      this.seq += 1;
      this.entries.push({ ...change, seq: this.seq });
      if (this.entries.length > this.keep) {
        this.entries.shift();
      }
    });
  }

  get token(): string {
    return `sync-${this.seq}`;
  }

  /** The events changed since a token: each event once, with its last change. `null` when the token is too old. */
  since(token: string): { token: string; changed: string[]; removed: string[] } | null {
    const match = /^sync-(\d+)$/.exec(token);
    const after = match === null ? -1 : Number(match[1]);
    const oldest = this.entries[0]?.seq ?? this.seq + 1;
    if (after < 0 || (after < oldest - 1 && this.entries.length > 0)) {
      return null;
    }
    const last = new Map<string, CalendarChange['kind']>();
    for (const entry of this.entries) {
      if (entry.seq > after) {
        last.set(entry.eventId, entry.kind);
      }
    }
    const changed = [...last.entries()].filter(([, kind]) => kind !== 'removed').map(([id]) => id);
    const removed = [...last.entries()].filter(([, kind]) => kind === 'removed').map(([id]) => id);
    return { token: this.token, changed, removed };
  }
}
