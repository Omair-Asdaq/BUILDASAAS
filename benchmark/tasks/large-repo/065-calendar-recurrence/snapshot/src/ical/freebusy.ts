import type { Calendar } from '../model/calendar.js';
import { busyIntervals } from '../schedule/freebusy.js';
import { formatIcalUtc } from './datetime.js';

/** A VFREEBUSY for `[from, to)`: the busy periods, in UTC, for scheduling with other systems. */
export function exportFreeBusy(calendars: readonly Calendar[], from: number, to: number, organizer: string, stamp: number): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//chronos//EN',
    'METHOD:PUBLISH',
    'BEGIN:VFREEBUSY',
    `DTSTAMP:${formatIcalUtc(stamp)}`,
    `DTSTART:${formatIcalUtc(from)}`,
    `DTEND:${formatIcalUtc(to)}`,
    `ORGANIZER:mailto:${organizer}`,
    ...busyIntervals(calendars, from, to).map((interval) => `FREEBUSY;FBTYPE=BUSY:${formatIcalUtc(interval.start)}/${formatIcalUtc(interval.end)}`),
    'END:VFREEBUSY',
    'END:VCALENDAR',
  ];
  return `${lines.join('\r\n')}\r\n`;
}
