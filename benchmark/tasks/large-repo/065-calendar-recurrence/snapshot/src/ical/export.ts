import type { Calendar } from '../model/calendar.js';
import type { CalendarEvent } from '../model/event.js';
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
  }
  out.push('END:VCALENDAR');
  return `${out.join('\r\n')}\r\n`;
}
