// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import {
  Calendar,
  ManualClock,
  agenda,
  availableSlots,
  conflicts,
  dueReminders,
  exportCalendar,
  formatInstant,
  formatRule,
  freeBusy,
  importCalendar,
  localDateTime,
  officeHours,
  parseRule,
  toInstant,
} from '../snapshot/src/index.js';

const NY = 'America/New_York';

function calendarIn(zone: string): Calendar {
  return new Calendar('cal-1', 'Test', zone, new ManualClock(Date.UTC(2023, 0, 1)));
}

function at(text: string, zone: string): number {
  const [date = '', time = '00:00'] = text.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  return toInstant(localDateTime(y ?? 0, m ?? 0, d ?? 0, h ?? 0, mi ?? 0), zone);
}

/** Starts of the occurrences of `[from, to)` on a zone's clock. */
function starts(calendar: Calendar, from: string, to: string, zone: string, title?: string): string[] {
  return calendar
    .occurrences(at(from, zone), at(to, zone))
    .filter((occurrence) => title === undefined || occurrence.title === title)
    .map((occurrence) => formatInstant(occurrence.start, zone));
}

/** The local days of an event's occurrences in a window. */
function days(rule: string, start: string, zone = NY, to = '2035-01-01T00:00'): string[] {
  const calendar = calendarIn(zone);
  calendar.add({ title: 'x', start, recurrence: rule });
  return starts(calendar, '1990-01-01T00:00', to, zone).map((text) => text.slice(0, 10));
}

const add = (calendar: Calendar, input: Record<string, unknown>) => calendar.add(input as never);
const edit = (calendar: Calendar, ...args: unknown[]) => (calendar as unknown as { editOccurrence(...a: unknown[]): unknown }).editOccurrence(...args);

describe('rules', () => {
  it('reads and writes every part of a rule, in the canonical order', () => {
    const cases: [string, string][] = [
      ['FREQ=MONTHLY;BYDAY=2TU;COUNT=6', 'FREQ=MONTHLY;COUNT=6;BYDAY=2TU'],
      ['BYSETPOS=-1;BYDAY=MO,TU,WE,TH,FR;FREQ=MONTHLY', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1'],
      ['FREQ=YEARLY;BYDAY=4TH;BYMONTH=11', 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH'],
      ['FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=-1,15', 'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=-1,15'],
      ['FREQ=WEEKLY;WKST=SU;BYDAY=TU,SU;INTERVAL=2', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;WKST=SU'],
      ['FREQ=WEEKLY;WKST=MO', 'FREQ=WEEKLY'],
      ['FREQ=YEARLY;UNTIL=20301231T235959Z;BYMONTH=1,7', 'FREQ=YEARLY;UNTIL=20301231T235959Z;BYMONTH=1,7'],
      ['FREQ=YEARLY;BYDAY=-1FR;BYMONTH=3', 'FREQ=YEARLY;BYMONTH=3;BYDAY=-1FR'],
    ];
    for (const [input, output] of cases) {
      expect(formatRule(parseRule(input))).toBe(output);
    }
  });

  it('refuses rules it cannot honour', () => {
    for (const bad of [
      'FREQ=WEEKLY;BYDAY=2TU',
      'FREQ=MONTHLY;BYMONTHDAY=0',
      'FREQ=MONTHLY;BYMONTHDAY=32',
      'FREQ=YEARLY;BYMONTH=13',
      'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=0',
      'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=400',
      'FREQ=MONTHLY;BYDAY=0MO',
      'FREQ=WEEKLY;WKST=XX',
      'FREQ=DAILY;BYHOUR=9',
      'FREQ=SECONDLY',
      'FREQ=MONTHLY;COUNT=2;UNTIL=20240101T000000Z',
    ]) {
      expect(() => parseRule(bad)).toThrow(expect.objectContaining({ code: 'invalid_rule' }));
    }
  });
});

describe('the wall clock', () => {
  it('keeps the local start time across DST changes, in both hemispheres', () => {
    const calendar = calendarIn(NY);
    calendar.add({ title: 'Spring', start: '2024-03-04T09:00', recurrence: 'FREQ=WEEKLY;COUNT=3' });
    calendar.add({ title: 'Fall', start: '2024-10-28T09:00', recurrence: 'FREQ=WEEKLY;COUNT=2' });
    calendar.add({ title: 'Sydney', zone: 'Australia/Sydney', start: '2024-04-05T09:00', recurrence: 'FREQ=DAILY;COUNT=3', durationMinutes: 45 });
    expect(starts(calendar, '2024-03-01T00:00', '2024-04-01T00:00', NY, 'Spring')).toEqual(['2024-03-04T09:00-05:00', '2024-03-11T09:00-04:00', '2024-03-18T09:00-04:00']);
    expect(starts(calendar, '2024-10-01T00:00', '2024-12-01T00:00', NY, 'Fall')).toEqual(['2024-10-28T09:00-04:00', '2024-11-04T09:00-05:00']);
    const sydney = calendar.occurrences(at('2024-04-01T00:00', NY), at('2024-04-10T00:00', NY)).filter((o) => o.title === 'Sydney');
    expect(sydney.map((o) => formatInstant(o.start, 'Australia/Sydney'))).toEqual(['2024-04-05T09:00+11:00', '2024-04-06T09:00+11:00', '2024-04-07T09:00+10:00']);
    expect(sydney.every((o) => o.end - o.start === 45 * 60_000)).toBe(true);
  });

  it('moves a skipped time forward and takes the first of a repeated one', () => {
    const calendar = calendarIn(NY);
    calendar.add({ title: 'Gap', start: '2024-03-09T02:30', recurrence: 'FREQ=DAILY;COUNT=3' });
    calendar.add({ title: 'Overlap', start: '2024-11-02T01:30', recurrence: 'FREQ=DAILY;COUNT=3' });
    expect(starts(calendar, '2024-03-01T00:00', '2024-03-20T00:00', NY, 'Gap')).toEqual(['2024-03-09T02:30-05:00', '2024-03-10T03:30-04:00', '2024-03-11T02:30-04:00']);
    expect(starts(calendar, '2024-11-01T00:00', '2024-11-10T00:00', NY, 'Overlap')).toEqual(['2024-11-02T01:30-04:00', '2024-11-03T01:30-04:00', '2024-11-04T01:30-05:00']);
    const lengths = calendar.occurrences(at('2024-03-01T00:00', NY), at('2024-03-20T00:00', NY)).map((o) => (o.end - o.start) / 60_000);
    expect(lengths).toEqual([60, 60, 60]);
  });
});

describe('what rules generate', () => {
  it('finds ordinal weekdays of each month, and starts with the start', () => {
    expect(days('FREQ=MONTHLY;BYDAY=2TU;COUNT=4', '2024-01-09T10:00')).toEqual(['2024-01-09', '2024-02-13', '2024-03-12', '2024-04-09']);
    expect(days('FREQ=MONTHLY;BYDAY=-1FR;COUNT=3', '2024-01-26T16:00')).toEqual(['2024-01-26', '2024-02-23', '2024-03-29']);
    expect(days('FREQ=MONTHLY;BYDAY=2TU;COUNT=3', '2024-01-03T10:00')).toEqual(['2024-01-03', '2024-01-09', '2024-02-13']);
    expect(days('FREQ=MONTHLY;INTERVAL=2;BYDAY=1MO,-1MO;COUNT=4', '2024-01-01T10:00')).toEqual(['2024-01-01', '2024-01-29', '2024-03-04', '2024-03-25']);
  });

  it('finds days of the month, skipping those a month lacks, and picks by position', () => {
    expect(days('FREQ=MONTHLY;BYMONTHDAY=31;COUNT=3', '2024-01-31T12:00')).toEqual(['2024-01-31', '2024-03-31', '2024-05-31']);
    expect(days('FREQ=MONTHLY;COUNT=3', '2024-01-30T12:00')).toEqual(['2024-01-30', '2024-03-30', '2024-04-30']);
    expect(days('FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3', '2024-01-31T08:00')).toEqual(['2024-01-31', '2024-02-29', '2024-03-31']);
    expect(days('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3', '2024-01-31T17:00')).toEqual(['2024-01-31', '2024-02-29', '2024-03-29']);
    expect(days('FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13;COUNT=4', '2023-10-13T09:00')).toEqual(['2023-10-13', '2024-09-13', '2024-12-13', '2025-06-13']);
  });

  it('repeats yearly by month and weekday, within the year, and on leap days', () => {
    expect(days('FREQ=YEARLY;BYMONTH=11;BYDAY=4TH;COUNT=3', '2024-11-28T15:00')).toEqual(['2024-11-28', '2025-11-27', '2026-11-26']);
    expect(days('FREQ=YEARLY;BYDAY=20MO;COUNT=3', '1997-05-19T09:00')).toEqual(['1997-05-19', '1998-05-18', '1999-05-17']);
    expect(days('FREQ=YEARLY;COUNT=3', '2024-02-29T12:00')).toEqual(['2024-02-29', '2028-02-29', '2032-02-29']);
    expect(days('FREQ=YEARLY;BYMONTHDAY=1;COUNT=3', '2024-01-01T12:00')).toEqual(['2024-01-01', '2024-02-01', '2024-03-01']);
  });

  it('starts weeks on WKST and limits days by month and weekday', () => {
    expect(days('FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=MO', '1997-08-05T09:00')).toEqual(['1997-08-05', '1997-08-10', '1997-08-19', '1997-08-24']);
    expect(days('FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=SU', '1997-08-05T09:00')).toEqual(['1997-08-05', '1997-08-17', '1997-08-19', '1997-08-31']);
    expect(days('FREQ=DAILY;BYMONTH=1;COUNT=4', '2024-01-30T09:00')).toEqual(['2024-01-30', '2024-01-31', '2025-01-01', '2025-01-02']);
    expect(days('FREQ=DAILY;BYDAY=SA,SU;COUNT=3', '2024-05-04T09:00')).toEqual(['2024-05-04', '2024-05-05', '2024-05-11']);
  });
});

describe('ending, exclusions and additions', () => {
  it('counts before exclusions, includes UNTIL, and adds extra dates', () => {
    const calendar = calendarIn('UTC');
    add(calendar, { title: 'Counted', start: '2024-05-01T09:00', recurrence: 'FREQ=DAILY;COUNT=5', exdates: ['2024-05-03T09:00'], rdates: ['2024-05-10T15:00'] });
    add(calendar, { title: 'Until', start: '2024-05-01T08:00', recurrence: 'FREQ=DAILY;UNTIL=20240503T080000Z' });
    expect(starts(calendar, '2024-04-01T00:00', '2024-06-01T00:00', 'UTC', 'Counted')).toEqual([
      '2024-05-01T09:00+00:00',
      '2024-05-02T09:00+00:00',
      '2024-05-04T09:00+00:00',
      '2024-05-05T09:00+00:00',
      '2024-05-10T15:00+00:00',
    ]);
    expect(starts(calendar, '2024-04-01T00:00', '2024-06-01T00:00', 'UTC', 'Until')).toEqual(['2024-05-01T08:00+00:00', '2024-05-02T08:00+00:00', '2024-05-03T08:00+00:00']);
  });

  it('answers windows far ahead for rules that never end, and for rules that never match again', () => {
    const calendar = calendarIn('Europe/Berlin');
    calendar.add({ title: 'Weekly', start: '2024-01-03T09:00', recurrence: 'FREQ=WEEKLY;BYDAY=WE' });
    calendar.add({ title: 'Never', start: '2024-01-30T09:00', recurrence: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30' });
    expect(starts(calendar, '2030-06-01T00:00', '2030-06-08T00:00', 'Europe/Berlin')).toEqual(['2030-06-05T09:00+02:00']);
    expect(starts(calendar, '2024-01-29T00:00', '2024-01-31T00:00', 'Europe/Berlin', 'Never')).toEqual(['2024-01-30T09:00+01:00']);
    expect(starts(calendar, '2025-01-01T00:00', '2026-01-01T00:00', 'Europe/Berlin', 'Never')).toEqual([]);
  });
});

describe('edited occurrences', () => {
  function series(): Calendar {
    const calendar = calendarIn(NY);
    calendar.add({ title: 'Review', start: '2024-03-04T09:00', recurrence: 'FREQ=WEEKLY;COUNT=4', reminders: [10] });
    edit(calendar, 'ev-1', '2024-03-11T09:00', { start: '2024-03-12T14:00', title: 'Moved' });
    edit(calendar, 'ev-1', '2024-03-18T09:00', { cancelled: true });
    edit(calendar, 'ev-1', '2024-03-25T09:00', { durationMinutes: 30 });
    return calendar;
  }

  it('moves, renames, shortens and cancels single occurrences', () => {
    const calendar = series();
    const found = calendar.occurrences(at('2024-03-01T00:00', NY), at('2024-04-01T00:00', NY)) as unknown as { title: string; start: number; end: number; originalStart: string; edited: boolean }[];
    expect(found.map((o) => [o.title, formatInstant(o.start, NY), (o.end - o.start) / 60_000, o.originalStart, o.edited])).toEqual([
      ['Review', '2024-03-04T09:00-05:00', 60, '2024-03-04T09:00', false],
      ['Moved', '2024-03-12T14:00-04:00', 60, '2024-03-11T09:00', true],
      ['Review', '2024-03-25T09:00-04:00', 30, '2024-03-25T09:00', true],
    ]);
    expect(starts(calendar, '2024-03-11T00:00', '2024-03-12T00:00', NY)).toEqual([]);
    expect(starts(calendar, '2024-03-12T00:00', '2024-03-13T00:00', NY)).toEqual(['2024-03-12T14:00-04:00']);
    edit(calendar, 'ev-1', '2024-03-11T09:00', { title: 'Moved again' });
    expect(calendar.occurrences(at('2024-03-12T00:00', NY), at('2024-03-13T00:00', NY)).map((o) => [o.title, formatInstant(o.start, NY)])).toEqual([['Moved again', '2024-03-12T14:00-04:00']]);
  });

  it('refuses to edit an occurrence the event does not have', () => {
    const calendar = series();
    for (const original of ['2024-03-13T09:00', '2024-04-01T09:00', '2024-03-04T10:00']) {
      expect(() => edit(calendar, 'ev-1', original, { title: 'x' })).toThrow(expect.objectContaining({ code: 'not_found' }));
    }
    add(calendar, { title: 'Gaps', start: '2024-06-03T09:00', recurrence: 'FREQ=DAILY;COUNT=3', exdates: ['2024-06-04T09:00'] });
    expect(() => edit(calendar, 'ev-2', '2024-06-04T09:00', { title: 'x' })).toThrow(expect.objectContaining({ code: 'not_found' }));
  });

  it('feeds free/busy, conflicts, reminders and the agenda', () => {
    const calendar = series();
    calendar.add({ title: 'Lunch', start: '2024-03-12T13:30', durationMinutes: 60 });
    const from = at('2024-03-12T00:00', NY);
    const to = at('2024-03-13T00:00', NY);
    expect(freeBusy([calendar], from, to).busyMinutes).toBe(90);
    expect(conflicts([calendar], from, to).map((c) => [c.first.title, c.second.title, c.overlapMinutes])).toEqual([['Lunch', 'Moved', 30]]);
    expect(dueReminders([calendar], at('2024-03-12T13:00', NY), at('2024-03-12T14:00', NY)).map((r) => [r.title, formatInstant(r.at, NY)])).toEqual([['Moved', '2024-03-12T13:50-04:00']]);
    expect(dueReminders([calendar], at('2024-03-18T08:00', NY), at('2024-03-18T10:00', NY))).toEqual([]);
    expect(agenda([calendar], at('2024-03-10T00:00', NY), at('2024-03-20T00:00', NY), NY)).toBe('Tue 2024-03-12\n  13:30-14:30 Lunch\n  14:00-15:00 Moved');
  });
});

describe('slots and what comes next', () => {
  it('offers slots and lists upcoming occurrences on the wall clock, edits applied', () => {
    const calendar = calendarIn(NY);
    calendar.add({ title: 'Standup', start: '2024-03-04T09:00', recurrence: 'FREQ=WEEKLY;COUNT=4' });
    edit(calendar, 'ev-1', '2024-03-18T09:00', { cancelled: true });
    const slots = availableSlots([calendar], {
      from: at('2024-03-11T08:00', NY),
      to: at('2024-03-11T12:00', NY),
      durationMinutes: 60,
      stepMinutes: 60,
      hours: officeHours(NY),
    });
    expect(slots.map((slot) => formatInstant(slot.start, NY))).toEqual(['2024-03-11T10:00-04:00', '2024-03-11T11:00-04:00']);
    expect(calendar.upcoming(at('2024-03-12T00:00', NY), 3).map((o) => formatInstant(o.start, NY))).toEqual(['2024-03-25T09:00-04:00']);
  });
});

describe('iCalendar', () => {
  it('exports rules, exclusions, additions and edits, and imports the same occurrences', () => {
    const calendar = calendarIn(NY);
    add(calendar, {
      title: 'Review',
      start: '2024-03-04T09:00',
      recurrence: 'FREQ=MONTHLY;BYDAY=1MO;COUNT=6',
      exdates: ['2024-05-06T09:00'],
      rdates: ['2024-05-08T11:00'],
    });
    edit(calendar, 'ev-1', '2024-04-01T09:00', { start: '2024-04-02T15:00', title: 'Review (moved)', durationMinutes: 90 });
    edit(calendar, 'ev-1', '2024-06-03T09:00', { cancelled: true });
    const text = exportCalendar(calendar);
    expect(text).toContain('RRULE:FREQ=MONTHLY;COUNT=6;BYDAY=1MO');
    expect(text).toContain('EXDATE;TZID=America/New_York:20240506T090000');
    expect(text).toContain('RDATE;TZID=America/New_York:20240508T110000');
    expect(text).toContain('RECURRENCE-ID;TZID=America/New_York:20240401T090000');
    expect(text).toContain('STATUS:CANCELLED');
    const copy = importCalendar(text, new ManualClock(0));
    const shape = (c: Calendar) =>
      (c.occurrences(at('2024-01-01T00:00', NY), at('2025-01-01T00:00', NY)) as unknown as { title: string; start: number; end: number; originalStart: string; edited: boolean }[]).map((o) => [
        o.title,
        formatInstant(o.start, NY),
        (o.end - o.start) / 60_000,
        o.originalStart,
        o.edited,
      ]);
    expect(shape(copy)).toEqual(shape(calendar));
    expect(shape(calendar).map((row) => row[1])).toEqual([
      '2024-03-04T09:00-05:00',
      '2024-04-02T15:00-04:00',
      '2024-05-08T11:00-04:00',
      '2024-07-01T09:00-04:00',
      '2024-08-05T09:00-04:00',
    ]);
  });
});
