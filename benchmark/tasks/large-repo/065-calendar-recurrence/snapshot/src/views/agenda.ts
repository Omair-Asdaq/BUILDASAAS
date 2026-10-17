import type { Calendar } from '../model/calendar.js';
import type { Occurrence } from '../model/occurrence.js';
import { dayOfWeek, formatDate } from '../time/civil.js';
import { dateOf } from '../time/local.js';
import { toLocal } from '../tz/convert.js';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function clock(instant: number, zone: string): string {
  const local = toLocal(instant, zone);
  return `${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`;
}

export interface AgendaDay {
  readonly date: string;
  readonly items: readonly { readonly time: string; readonly title: string; readonly calendarId: string; readonly eventId: string }[];
}

/** The occurrences of `[from, to)` grouped by day on the viewer's wall clock. */
export function agendaDays(calendars: readonly Calendar[], from: number, to: number, zone: string): AgendaDay[] {
  const all: (Occurrence & { calendarId: string })[] = calendars.flatMap((calendar) => calendar.occurrences(from, to).map((occurrence) => ({ ...occurrence, calendarId: calendar.id })));
  all.sort((a, b) => a.start - b.start || a.calendarId.localeCompare(b.calendarId) || a.eventId.localeCompare(b.eventId));
  const days = new Map<string, AgendaDay['items'][number][]>();
  for (const occurrence of all) {
    const date = formatDate(dateOf(toLocal(occurrence.allDay ? Math.max(occurrence.start, from) : occurrence.start, zone)));
    const time = occurrence.allDay ? 'all day' : `${clock(occurrence.start, zone)}-${clock(occurrence.end, zone)}`;
    const items = days.get(date) ?? [];
    items.push({ time, title: occurrence.title, calendarId: occurrence.calendarId, eventId: occurrence.eventId });
    days.set(date, items);
  }
  return [...days.entries()].map(([date, items]) => ({ date, items }));
}

/** The agenda as text: a heading per day, an indented line per occurrence. */
export function agenda(calendars: readonly Calendar[], from: number, to: number, zone: string): string {
  return agendaDays(calendars, from, to, zone)
    .map((day) => {
      const [year, month, dayOfMonth] = day.date.split('-').map(Number);
      const name = DAY_NAMES[dayOfWeek({ year: year ?? 0, month: month ?? 0, day: dayOfMonth ?? 0 })];
      return [`${name} ${day.date}`, ...day.items.map((item) => `  ${item.time} ${item.title}`)].join('\n');
    })
    .join('\n');
}
