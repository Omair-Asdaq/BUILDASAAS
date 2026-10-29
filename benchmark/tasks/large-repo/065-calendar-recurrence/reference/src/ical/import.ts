import type { Clock } from '../clock.js';
import { CalendarError } from '../errors.js';
import { Calendar } from '../model/calendar.js';
import type { EventInput, OccurrenceChanges, ResponseStatus } from '../model/event.js';
import type { LocalDateTime } from '../time/local.js';
import { parseRule } from '../model/recurrence.js';
import { naiveMs } from '../time/local.js';
import { toInstant, toLocal } from '../tz/convert.js';
import { getZone } from '../tz/zones.js';
import { parseIcalDateTime } from './datetime.js';
import { parseDuration, parseLine, unescapeText, unfold } from './lines.js';
import type { ContentLine } from './lines.js';

const PARTSTAT_TO_STATUS: Readonly<Record<string, ResponseStatus>> = { 'NEEDS-ACTION': 'needs-action', ACCEPTED: 'accepted', DECLINED: 'declined', TENTATIVE: 'tentative' };

/** The VEVENT blocks of a VCALENDAR, each as its content lines (VALARMs are kept apart). */
export function veventBlocks(text: string): { lines: ContentLine[]; alarms: ContentLine[][] }[] {
  const lines = unfold(text).map(parseLine);
  if (lines[0]?.name !== 'BEGIN' || lines[0].value.toUpperCase() !== 'VCALENDAR') {
    throw new CalendarError('invalid_ical', 'the text does not start with BEGIN:VCALENDAR');
  }
  const out: { lines: ContentLine[]; alarms: ContentLine[][] }[] = [];
  let current: { lines: ContentLine[]; alarms: ContentLine[][] } | null = null;
  let alarm: ContentLine[] | null = null;
  for (const entry of lines) {
    const value = entry.value.toUpperCase();
    if (entry.name === 'BEGIN' && value === 'VEVENT') {
      current = { lines: [], alarms: [] };
    } else if (entry.name === 'END' && value === 'VEVENT') {
      if (current !== null) {
        out.push(current);
      }
      current = null;
    } else if (entry.name === 'BEGIN' && value === 'VALARM') {
      alarm = [];
    } else if (entry.name === 'END' && value === 'VALARM') {
      if (alarm !== null) {
        current?.alarms.push(alarm);
      }
      alarm = null;
    } else if (alarm !== null) {
      alarm.push(entry);
    } else if (current !== null) {
      current.lines.push(entry);
    }
  }
  return out;
}

function first(lines: readonly ContentLine[], name: string): ContentLine | undefined {
  return lines.find((entry) => entry.name === name);
}

/**
 * The start of a VEVENT as a zone and a local time; UTC times keep their instant, in UTC. A DATE with no TZID
 * floats: it is that day wherever the calendar is, so it takes `floatingZone`.
 */
export function readStart(entry: ContentLine, floatingZone = 'UTC'): { zone: string; start: ReturnType<typeof parseIcalDateTime>['local']; allDay: boolean } {
  const parsed = parseIcalDateTime(entry.value);
  if (parsed.date || entry.params.VALUE === 'DATE') {
    return { zone: entry.params.TZID ?? floatingZone, start: parsed.local, allDay: true };
  }
  if (parsed.utc) {
    return { zone: 'UTC', start: parsed.local, allDay: false };
  }
  const zone = entry.params.TZID ?? 'UTC';
  getZone(zone);
  return { zone, start: parsed.local, allDay: false };
}

/** A date-time property's value as a local time in `zone` (converted from its TZID, or from UTC). */
function localIn(entry: ContentLine, value: string, zone: string): LocalDateTime {
  const parsed = parseIcalDateTime(value);
  if (parsed.date) {
    return parsed.local;
  }
  const from = parsed.utc ? 'UTC' : (entry.params.TZID ?? zone);
  return from === zone ? parsed.local : toLocal(toInstant(parsed.local, from), zone);
}

/** Every value of a list property (EXDATE, RDATE), possibly over several lines, as local times in `zone`. */
function dateValues(lines: readonly ContentLine[], name: string, zone: string): LocalDateTime[] {
  return lines.filter((entry) => entry.name === name).flatMap((entry) => entry.value.split(',').map((value) => localIn(entry, value, zone)));
}

/** An event's fields from its VEVENT lines. */
export function eventInput(lines: readonly ContentLine[], alarms: readonly ContentLine[][], floatingZone = 'UTC'): EventInput & { uid: string } {
  const dtstart = first(lines, 'DTSTART');
  const uid = first(lines, 'UID')?.value;
  if (dtstart === undefined || uid === undefined) {
    throw new CalendarError('invalid_ical', 'a VEVENT needs a UID and a DTSTART');
  }
  const { zone, start, allDay } = readStart(dtstart, floatingZone);
  let durationMinutes = allDay ? 1440 : 60;
  const duration = first(lines, 'DURATION');
  const dtend = first(lines, 'DTEND');
  if (duration !== undefined) {
    durationMinutes = parseDuration(duration.value);
  } else if (dtend !== undefined) {
    const end = readStart(dtend, floatingZone);
    durationMinutes = allDay ? Math.round((naiveMs(end.start) - naiveMs(start)) / 60_000) : Math.round((toInstant(end.start, end.zone) - toInstant(start, zone)) / 60_000);
  }
  const rrule = first(lines, 'RRULE');
  return {
    exdates: dateValues(lines, 'EXDATE', zone),
    rdates: dateValues(lines, 'RDATE', zone),
    uid,
    title: unescapeText(first(lines, 'SUMMARY')?.value ?? '(no title)'),
    zone,
    start,
    durationMinutes,
    allDay,
    recurrence: rrule === undefined ? null : parseRule(rrule.value),
    location: unescapeText(first(lines, 'LOCATION')?.value ?? ''),
    description: unescapeText(first(lines, 'DESCRIPTION')?.value ?? ''),
    busy: first(lines, 'TRANSP')?.value.toUpperCase() !== 'TRANSPARENT',
    organizer: first(lines, 'ORGANIZER')?.value.replace(/^mailto:/i, '') ?? null,
    attendees: lines.filter((entry) => entry.name === 'ATTENDEE').map((entry) => ({ email: entry.value.replace(/^mailto:/i, ''), optional: entry.params.ROLE === 'OPT-PARTICIPANT' })),
    reminders: alarms.flatMap((alarm) => {
      const trigger = first(alarm, 'TRIGGER');
      return trigger === undefined ? [] : [Math.abs(parseDuration(trigger.value))];
    }),
  };
}

/** A calendar from iCalendar text. Attendees keep the answers the text records. */
export function importCalendar(text: string, clock: Clock, options: { id?: string; zone?: string } = {}): Calendar {
  const lines = unfold(text).map(parseLine);
  const name = unescapeText(first(lines, 'X-WR-CALNAME')?.value ?? 'Imported');
  const zone = options.zone ?? first(lines, 'X-WR-TIMEZONE')?.value ?? 'UTC';
  const calendar = new Calendar(options.id ?? 'cal-imported', name, zone, clock);
  const blocks = veventBlocks(text);
  const overrides = blocks.filter((block) => first(block.lines, 'RECURRENCE-ID') !== undefined);
  const byUid = new Map<string, string>();
  for (const block of blocks.filter((candidate) => first(candidate.lines, 'RECURRENCE-ID') === undefined)) {
    const input = eventInput(block.lines, block.alarms, zone);
    const event = calendar.add(input);
    for (const entry of block.lines.filter((candidate) => candidate.name === 'ATTENDEE')) {
      const attendee = event.attendees.find((candidate) => candidate.email === entry.value.replace(/^mailto:/i, '').toLowerCase());
      const status = PARTSTAT_TO_STATUS[entry.params.PARTSTAT ?? 'NEEDS-ACTION'];
      if (attendee !== undefined && status !== undefined) {
        attendee.status = status;
      }
    }
    byUid.set(event.uid, event.id);
  }
  // Edited occurrences: a VEVENT with the series' UID and the RECURRENCE-ID of the occurrence it changes.
  for (const block of overrides) {
    const eventId = byUid.get(first(block.lines, 'UID')?.value ?? '');
    if (eventId === undefined) {
      throw new CalendarError('invalid_ical', 'an edited occurrence names a series that is not there');
    }
    const event = calendar.get(eventId);
    const recurrenceId = first(block.lines, 'RECURRENCE-ID') as ContentLine;
    const original = localIn(recurrenceId, recurrenceId.value, event.zone);
    if (first(block.lines, 'STATUS')?.value.toUpperCase() === 'CANCELLED') {
      calendar.editOccurrence(eventId, original, { cancelled: true });
      continue;
    }
    const changes: OccurrenceChanges = {};
    const dtstart = first(block.lines, 'DTSTART');
    if (dtstart !== undefined) {
      const start = localIn(dtstart, dtstart.value, event.zone);
      if (naiveMs(start) !== naiveMs(original)) {
        changes.start = start;
      }
    }
    const duration = first(block.lines, 'DURATION');
    if (duration !== undefined && parseDuration(duration.value) !== event.durationMinutes) {
      changes.durationMinutes = parseDuration(duration.value);
    }
    const summary = first(block.lines, 'SUMMARY');
    if (summary !== undefined && unescapeText(summary.value) !== event.title) {
      changes.title = unescapeText(summary.value);
    }
    calendar.editOccurrence(eventId, original, changes);
  }
  return calendar;
}

/** The local time of a UTC-written value in another zone: what a TZID-less UTC DTSTART means there. */
export function utcValueIn(value: string, zone: string): ReturnType<typeof toLocal> {
  const parsed = parseIcalDateTime(value);
  return toLocal(toInstant(parsed.local, 'UTC'), zone);
}
