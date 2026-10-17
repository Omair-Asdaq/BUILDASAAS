import type { Calendar } from '../model/calendar.js';
import type { CalendarEvent, OccurrenceEdit } from '../model/event.js';
import type { LocalDateTime } from '../time/local.js';
import { formatRule } from '../model/recurrence.js';
import { formatIcalDate, formatIcalLocal, formatIcalUtc } from './datetime.js';
import { escapeText, formatDuration, formatLine } from './lines.js';
import type { ContentLine } from './lines.js';

const STATUS_TO_PARTSTAT = { 'needs-action': 'NEEDS-ACTION', accepted: 'ACCEPTED', declined: 'DECLINED', tentative: 'TENTATIVE' } as const;

function line(name: string, value: string, params: Record<string, string> = {}): ContentLine {
  return { name, params, value };
}

/** The content lines of one event's VEVENT, without BEGIN and END. */
export function eventLines(event: CalendarEvent, stamp: number): ContentLine[] {
  const lines: ContentLine[] = [line('UID', event.uid), line('DTSTAMP', formatIcalUtc(stamp)), line('SUMMARY', escapeText(event.title))];
  if (event.allDay) {
    lines.push(line('DTSTART', formatIcalDate(event.start), { VALUE: 'DATE' }));
  } else {
    lines.push(line('DTSTART', formatIcalLocal(event.start), { TZID: event.zone }));
  }
  lines.push(line('DURATION', formatDuration(event.durationMinutes)));
  if (event.recurrence !== null) {
    lines.push(line('RRULE', formatRule(event.recurrence)));
  }
  if (event.exdates.length > 0) {
    lines.push(dateList('EXDATE', event.exdates, event));
  }
  if (event.rdates.length > 0) {
    lines.push(dateList('RDATE', event.rdates, event));
  }
  if (event.location !== '') {
    lines.push(line('LOCATION', escapeText(event.location)));
  }
  if (event.description !== '') {
    lines.push(line('DESCRIPTION', escapeText(event.description)));
  }
  if (!event.busy) {
    lines.push(line('TRANSP', 'TRANSPARENT'));
  }
  if (event.organizer !== null) {
    lines.push(line('ORGANIZER', `mailto:${event.organizer}`));
  }
  for (const attendee of event.attendees) {
    lines.push(line('ATTENDEE', `mailto:${attendee.email}`, { PARTSTAT: STATUS_TO_PARTSTAT[attendee.status], ROLE: attendee.optional ? 'OPT-PARTICIPANT' : 'REQ-PARTICIPANT' }));
  }
  return lines;
}

/** A local time of the event as a property: a DATE for all-day events, otherwise with the event's TZID. */
function dateLine(name: string, value: LocalDateTime, event: CalendarEvent): ContentLine {
  return event.allDay ? line(name, formatIcalDate(value), { VALUE: 'DATE' }) : line(name, formatIcalLocal(value), { TZID: event.zone });
}

function dateList(name: string, values: readonly LocalDateTime[], event: CalendarEvent): ContentLine {
  return event.allDay
    ? line(name, values.map(formatIcalDate).join(','), { VALUE: 'DATE' })
    : line(name, values.map(formatIcalLocal).join(','), { TZID: event.zone });
}

/** An edited occurrence as its own VEVENT: the event's UID and the occurrence's RECURRENCE-ID. */
function editLines(event: CalendarEvent, edit: OccurrenceEdit, stamp: number): string[] {
  const lines: ContentLine[] = [
    line('UID', event.uid),
    line('DTSTAMP', formatIcalUtc(stamp)),
    dateLine('RECURRENCE-ID', edit.originalStart, event),
    line('SUMMARY', escapeText(edit.title ?? event.title)),
    dateLine('DTSTART', edit.start ?? edit.originalStart, event),
    line('DURATION', formatDuration(edit.durationMinutes ?? event.durationMinutes)),
  ];
  if (edit.cancelled === true) {
    lines.push(line('STATUS', 'CANCELLED'));
  }
  return ['BEGIN:VEVENT', ...lines.map(formatLine), 'END:VEVENT'];
}

function alarmLines(minutes: number): string[] {
  return ['BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:-${formatDuration(minutes)}`, 'DESCRIPTION:Reminder', 'END:VALARM'];
}

/** A calendar as iCalendar text (CRLF line ends, folded lines). */
export function exportCalendar(calendar: Calendar): string {
  const stamp = calendar.clock.now();
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//chronos//EN', formatLine(line('X-WR-CALNAME', escapeText(calendar.name))), formatLine(line('X-WR-TIMEZONE', calendar.defaultZone))];
  for (const event of calendar.events()) {
    out.push('BEGIN:VEVENT', ...eventLines(event, stamp).map(formatLine));
    for (const minutes of event.reminders) {
      out.push(...alarmLines(minutes));
    }
    out.push('END:VEVENT');
    for (const edit of event.edits) {
      out.push(...editLines(event, edit, stamp));
    }
  }
  out.push('END:VCALENDAR');
  return `${out.join('\r\n')}\r\n`;
}
