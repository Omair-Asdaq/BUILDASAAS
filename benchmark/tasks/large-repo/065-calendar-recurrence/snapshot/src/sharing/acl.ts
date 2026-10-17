import { CalendarError } from '../errors.js';
import type { Calendar } from '../model/calendar.js';
import type { Occurrence } from '../model/occurrence.js';

/** What a person may see or do with a calendar shared with them. */
export type ShareLevel = 'free-busy' | 'read' | 'write' | 'owner';

const RANK: Readonly<Record<ShareLevel, number>> = { 'free-busy': 1, read: 2, write: 3, owner: 4 };

export class CalendarSharing {
  private readonly grants = new Map<string, Map<string, ShareLevel>>();

  share(calendar: Calendar, email: string, level: ShareLevel): void {
    const entries = this.grants.get(calendar.id) ?? new Map<string, ShareLevel>();
    entries.set(email.toLowerCase(), level);
    this.grants.set(calendar.id, entries);
  }

  unshare(calendar: Calendar, email: string): void {
    this.grants.get(calendar.id)?.delete(email.toLowerCase());
  }

  levelOf(calendar: Calendar, email: string): ShareLevel | null {
    return this.grants.get(calendar.id)?.get(email.toLowerCase()) ?? null;
  }

  can(calendar: Calendar, email: string, needed: ShareLevel): boolean {
    const level = this.levelOf(calendar, email);
    return level !== null && RANK[level] >= RANK[needed];
  }

  /**
   * What a viewer sees of `[from, to)`: full occurrences with `read` or more, occurrences stripped to "Busy"
   * (busy events only) with `free-busy`, and a refusal with nothing.
   */
  view(calendar: Calendar, email: string, from: number, to: number): Occurrence[] {
    if (this.can(calendar, email, 'read')) {
      return calendar.occurrences(from, to);
    }
    if (this.can(calendar, email, 'free-busy')) {
      return calendar
        .occurrences(from, to)
        .filter((occurrence) => calendar.get(occurrence.eventId).busy)
        .map((occurrence) => ({ ...occurrence, title: 'Busy', eventId: 'busy' }));
    }
    throw new CalendarError('not_found', `no calendar ${calendar.id}`);
  }

  /** Everyone a calendar is shared with, and how. */
  sharedWith(calendar: Calendar): { email: string; level: ShareLevel }[] {
    return [...(this.grants.get(calendar.id)?.entries() ?? [])].map(([email, level]) => ({ email, level })).sort((a, b) => a.email.localeCompare(b.email));
  }
}
