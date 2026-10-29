import { CalendarError } from '../errors.js';
import type { Calendar } from '../model/calendar.js';
import type { CalendarEvent } from '../model/event.js';
import { formatLocal, naiveMs, parseLocal } from '../time/local.js';

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index] as string;
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      out.push(field);
      field = '';
    } else {
      field += char;
    }
  }
  out.push(field);
  return out;
}

/**
 * Events from CSV with a header naming `title`, `start`, `end` (local date-times) and optionally `zone`,
 * `location`. End is on the same wall clock as start. Returns the events added.
 */
export function importCsv(calendar: Calendar, text: string): CalendarEvent[] {
  const [header, ...rows] = text.trim().split(/\r?\n/);
  const columns = splitCsvLine(header ?? '').map((column) => column.trim().toLowerCase());
  for (const required of ['title', 'start', 'end']) {
    if (!columns.includes(required)) {
      throw new CalendarError('invalid_request', `the CSV needs a ${required} column`);
    }
  }
  return rows
    .filter((row) => row.trim() !== '')
    .map((row, index) => {
      const cells = splitCsvLine(row);
      const value = (name: string) => (cells[columns.indexOf(name)] ?? '').trim();
      const start = parseLocal(value('start'));
      const end = parseLocal(value('end'));
      const minutes = Math.round((naiveMs(end) - naiveMs(start)) / 60_000);
      if (minutes <= 0) {
        throw new CalendarError('invalid_request', `row ${index + 2}: the end is not after the start`);
      }
      return calendar.add({
        title: value('title'),
        start,
        durationMinutes: minutes,
        ...(value('zone') === '' ? {} : { zone: value('zone') }),
        ...(value('location') === '' ? {} : { location: value('location') }),
      });
    });
}

export function exportCsv(calendar: Calendar): string {
  const quote = (text: string) => (/[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  const rows = calendar.events().map((event) => {
    const end = new Date(naiveMs(event.start) + event.durationMinutes * 60_000);
    const endLocal = { year: end.getUTCFullYear(), month: end.getUTCMonth() + 1, day: end.getUTCDate(), hour: end.getUTCHours(), minute: end.getUTCMinutes(), second: end.getUTCSeconds() };
    return [event.title, formatLocal(event.start), formatLocal(endLocal), event.zone, event.location].map(quote).join(',');
  });
  return ['title,start,end,zone,location', ...rows].join('\n');
}
