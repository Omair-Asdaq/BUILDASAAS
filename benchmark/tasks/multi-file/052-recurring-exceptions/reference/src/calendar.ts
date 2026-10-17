import type { Occurrence } from './occurrences.js';
import type { Resource } from './resources.js';
import { DAY, MINUTE, clockTime, formatTime, overlaps, startOfDay, type Span } from './time.js';

/**
 * One heading per day, one line per occurrence; a moved one says where it came from:
 *
 *     2026-03-16
 *       09:00-09:30  Standup (ana)
 *       14:00-14:30  Standup (ana)  (moved from 2026-03-18T09:00)
 */
export function renderAgenda(occurrences: readonly Occurrence[]): string {
  const lines: string[] = [];
  let day = '';
  for (const occurrence of occurrences) {
    const date = formatTime(occurrence.start).slice(0, 10);
    if (date !== day) {
      lines.push(date);
      day = date;
    }
    const moved = occurrence.start === occurrence.originalStart ? '' : `  (moved from ${formatTime(occurrence.originalStart)})`;
    lines.push(
      `  ${clockTime(occurrence.start)}-${clockTime(occurrence.end)}  ${occurrence.title} (${occurrence.owner})${moved}`,
    );
  }
  return lines.join('\n');
}

/** The free spans of at least `minMs` on the day of `day`, within the room's opening hours. */
export function freeSlots(resource: Resource, occurrences: readonly Occurrence[], day: number, minMs: number): Span[] {
  const open: Span = {
    start: startOfDay(day) + resource.opens * MINUTE,
    end: startOfDay(day) + resource.closes * MINUTE,
  };
  const busy = occurrences.filter((occurrence) => overlaps(occurrence, open)).sort((a, b) => a.start - b.start);
  const slots: Span[] = [];
  let cursor = open.start;
  for (const occurrence of busy) {
    if (occurrence.start - cursor >= minMs) {
      slots.push({ start: cursor, end: occurrence.start });
    }
    cursor = Math.max(cursor, occurrence.end);
  }
  if (open.end - cursor >= minMs) {
    slots.push({ start: cursor, end: open.end });
  }
  return slots;
}

/** Booked time over opening time between two midnights, as a whole percentage. */
export function utilisation(resource: Resource, occurrences: readonly Occurrence[], from: number, to: number): number {
  const days = Math.round((to - from) / DAY);
  const open = days * (resource.closes - resource.opens) * MINUTE;
  const booked = occurrences.reduce(
    (total, occurrence) => total + Math.max(0, Math.min(occurrence.end, to) - Math.max(occurrence.start, from)),
    0,
  );
  return open === 0 ? 0 : Math.round((booked / open) * 100);
}
