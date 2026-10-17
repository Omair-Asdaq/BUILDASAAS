/** One time an event happens. */
export interface Occurrence {
  readonly eventId: string;
  readonly title: string;
  /** Instants. */
  readonly start: number;
  readonly end: number;
  readonly allDay: boolean;
  /** The local time the rule gave the occurrence, before any edit: `2024-03-11T09:00`. */
  readonly originalStart: string;
  /** Whether the occurrence was changed on its own. */
  readonly edited: boolean;
}

export function overlaps(a: { start: number; end: number }, from: number, to: number): boolean {
  return a.start < to && a.end > from;
}

export function compareOccurrences(a: Occurrence, b: Occurrence): number {
  return a.start - b.start || a.eventId.localeCompare(b.eventId, 'en', { numeric: true });
}

/** Elapsed minutes of an occurrence. */
export function lengthMinutes(occurrence: { start: number; end: number }): number {
  return Math.round((occurrence.end - occurrence.start) / 60_000);
}
