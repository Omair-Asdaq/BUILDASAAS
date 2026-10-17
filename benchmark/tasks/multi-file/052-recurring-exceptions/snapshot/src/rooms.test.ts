import { describe, expect, it } from 'vitest';

import { ManualClock } from './clock.js';
import { BookingError } from './errors.js';
import { describeRule, expand, rrule, validateRule, type Rule, type Weekday } from './recurrence.js';
import { BookingService } from './service.js';
import { DAY, at, formatTime, icsTime, weekdayOf } from './time.js';

const T0 = at('2026-03-14T12:00');
const STANDUP: Rule = { freq: 'weekly', byWeekday: [1, 3], count: 6 };

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof BookingError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a BookingError');
}

function setup(): { service: BookingService; roomId: string; otherId: string } {
  const service = new BookingService({ clock: new ManualClock(T0) });
  const room = service.addResource('Room A', 6);
  const other = service.addResource('Room B', 4);
  return { service, roomId: room.id, otherId: other.id };
}

function book(service: BookingService, roomId: string, title: string, start: string, minutes: number, rule?: Rule) {
  return service.book({ resourceId: roomId, owner: title === 'Standup' ? 'ana' : 'ben', title, start: at(start), durationMinutes: minutes, rule });
}

const times = (starts: readonly number[]): string[] => starts.map(formatTime);

describe('time', () => {
  it('reads and writes times as UTC, and knows the weekday', () => {
    expect(formatTime(at('2026-03-16T09:00'))).toBe('2026-03-16T09:00');
    expect(weekdayOf(at('2026-03-16T09:00'))).toBe(1);
    expect(weekdayOf(at('2026-03-22T09:00'))).toBe(7);
    expect(icsTime(at('2026-03-16T09:05'))).toBe('20260316T090500Z');
    for (const bad of ['2026-02-30T09:00', '2026-03-16 09:00', '2026-03-16T9:00']) {
      expect(refusal(() => at(bad))).toBe('invalid_time');
    }
  });
});

describe('recurrence', () => {
  it('expands daily and weekly rules', () => {
    const start = at('2026-03-16T09:00');
    expect(times(expand(start, { freq: 'daily', interval: 2, count: 4 }, Infinity))).toEqual([
      '2026-03-16T09:00',
      '2026-03-18T09:00',
      '2026-03-20T09:00',
      '2026-03-22T09:00',
    ]);
    expect(
      times(expand(at('2026-03-18T10:00'), { freq: 'weekly', byWeekday: [3, 1], until: at('2026-03-30T10:00') }, Infinity)),
    ).toEqual(['2026-03-18T10:00', '2026-03-23T10:00', '2026-03-25T10:00', '2026-03-30T10:00']);
    expect(times(expand(start, { freq: 'weekly', interval: 2, count: 3 }, Infinity))).toEqual([
      '2026-03-16T09:00',
      '2026-03-30T09:00',
      '2026-04-13T09:00',
    ]);
    expect(times(expand(start, STANDUP, at('2026-03-23T09:00')))).toEqual(['2026-03-16T09:00', '2026-03-18T09:00']);
    expect(times(expand(start, undefined, Infinity))).toEqual(['2026-03-16T09:00']);
  });

  it('refuses a rule that does not end, or does not make sense', () => {
    const start = at('2026-03-16T09:00');
    const bad: Rule[] = [
      { freq: 'daily', interval: 0, count: 3 },
      { freq: 'daily', byWeekday: [1], count: 3 },
      { freq: 'weekly', byWeekday: [8] as unknown as readonly Weekday[], count: 3 },
      { freq: 'weekly', count: 3, until: at('2026-04-01T09:00') },
      { freq: 'weekly' },
      { freq: 'weekly', count: 0 },
      { freq: 'weekly', until: at('2026-03-15T09:00') },
    ];
    for (const rule of bad) {
      expect(refusal(() => validateRule(rule, start))).toBe('invalid_rule');
    }
    validateRule(STANDUP, start);
  });

  it('describes a rule, for people and for calendars', () => {
    const fortnightly: Rule = { freq: 'daily', interval: 2, until: at('2026-04-01T09:00') };
    expect(describeRule(STANDUP)).toBe('weekly on Mon, Wed, 6 times');
    expect(describeRule(fortnightly)).toBe('every 2 days, until 2026-04-01T09:00');
    expect(rrule(STANDUP)).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE;COUNT=6');
    expect(rrule(fortnightly)).toBe('FREQ=DAILY;INTERVAL=2;UNTIL=20260401T090000Z');
  });
});

describe('booking', () => {
  it('knows its rooms and their hours', () => {
    const { service } = setup();
    expect(service.resources.get('room_1')).toEqual({ id: 'room_1', name: 'Room A', capacity: 6, opens: 480, closes: 1200 });
    expect(refusal(() => service.addResource('Late', 2, '20:00', '08:00'))).toBe('invalid_time');
    expect(refusal(() => service.addResource('Odd', 2, '8am'))).toBe('invalid_time');
    expect(refusal(() => service.agenda('room_9', T0, T0 + DAY))).toBe('unknown_resource');
  });

  it('books once or as a series, within opening hours, free, and in the future', () => {
    const { service, roomId, otherId } = setup();
    const series = book(service, roomId, 'Standup', '2026-03-16T09:00', 30, STANDUP);
    expect(series).toMatchObject({ id: 'bk_1', owner: 'ana', durationMs: 30 * 60_000, status: 'active' });
    expect(refusal(() => book(service, roomId, 'Workshop', '2026-03-30T09:15', 60))).toBe('conflict');
    expect(refusal(() => book(service, roomId, 'Workshop', '2026-03-26T09:00', 30, { freq: 'daily', count: 5 }))).toBe(
      'conflict',
    );
    expect(refusal(() => book(service, roomId, 'Workshop', '2026-03-17T19:30', 60))).toBe('outside_hours');
    expect(refusal(() => book(service, roomId, 'Workshop', '2026-03-17T07:45', 30))).toBe('outside_hours');
    expect(refusal(() => book(service, roomId, 'Workshop', '2026-03-14T12:00', 30))).toBe('in_the_past');
    expect(refusal(() => book(service, roomId, 'Workshop', '2026-03-17T10:00', 10))).toBe('invalid_time');
    expect(refusal(() => book(service, roomId, 'Workshop', '2026-03-17T10:00', 30, { freq: 'daily' }))).toBe('invalid_rule');
    expect(book(service, roomId, 'Workshop', '2026-03-26T09:00', 30, { freq: 'daily', count: 4 }).id).toBe('bk_2');
    expect(book(service, otherId, 'Elsewhere', '2026-03-16T09:00', 30).id).toBe('bk_3');
  });

  it('cancels a whole booking, and tells its owner', () => {
    const { service, roomId } = setup();
    const series = book(service, roomId, 'Standup', '2026-03-16T09:00', 30, STANDUP);
    service.cancel(series.id);
    expect(service.agenda(roomId, T0, at('2026-04-30T00:00'))).toEqual([]);
    expect(book(service, roomId, 'Interview', '2026-03-18T09:00', 30).status).toBe('active');
    expect(refusal(() => service.cancel(series.id))).toBe('already_cancelled');
    expect(refusal(() => service.cancel('bk_9'))).toBe('unknown_booking');
    expect(service.outbox.list('ana').map((notice) => [notice.kind, notice.text])).toEqual([
      ['booked', 'Booked Standup in Room A, 2026-03-16T09:00-09:30, weekly on Mon, Wed, 6 times'],
      ['cancelled', 'Cancelled Standup in Room A, 2026-03-16T09:00-09:30, weekly on Mon, Wed, 6 times'],
    ]);
  });
});

describe('the calendar', () => {
  it("lists a room's agenda and renders it by day", () => {
    const { service, roomId, otherId } = setup();
    book(service, roomId, 'Standup', '2026-03-16T09:00', 30, STANDUP);
    book(service, roomId, 'Review', '2026-03-16T14:00', 60);
    book(service, otherId, 'Elsewhere', '2026-03-16T09:00', 30);
    const from = at('2026-03-16T00:00');
    const to = at('2026-03-19T00:00');
    expect(service.agenda(roomId, from, to).map((occurrence) => [formatTime(occurrence.start), occurrence.title])).toEqual([
      ['2026-03-16T09:00', 'Standup'],
      ['2026-03-16T14:00', 'Review'],
      ['2026-03-18T09:00', 'Standup'],
    ]);
    expect(service.renderAgenda(roomId, from, to)).toBe(
      [
        '2026-03-16',
        '  09:00-09:30  Standup (ana)',
        '  14:00-15:00  Review (ben)',
        '2026-03-18',
        '  09:00-09:30  Standup (ana)',
      ].join('\n'),
    );
  });

  it('includes an occurrence that is under way when the window opens', () => {
    const { service, roomId } = setup();
    book(service, roomId, 'Standup', '2026-03-16T09:00', 30, STANDUP);
    expect(times(service.agenda(roomId, at('2026-03-16T09:15'), at('2026-03-17T00:00')).map((o) => o.start))).toEqual([
      '2026-03-16T09:00',
    ]);
    expect(service.agenda(roomId, at('2026-03-16T09:30'), at('2026-03-17T00:00'))).toEqual([]);
  });

  it('finds free slots and measures utilisation', () => {
    const { service, roomId } = setup();
    book(service, roomId, 'Standup', '2026-03-16T09:00', 30, STANDUP);
    book(service, roomId, 'Review', '2026-03-16T14:00', 60);
    const day = at('2026-03-16T00:00');
    expect(service.freeSlots(roomId, day, 60).map((slot) => `${formatTime(slot.start)}/${formatTime(slot.end)}`)).toEqual([
      '2026-03-16T08:00/2026-03-16T09:00',
      '2026-03-16T09:30/2026-03-16T14:00',
      '2026-03-16T15:00/2026-03-16T20:00',
    ]);
    expect(service.freeSlots(roomId, day, 120)).toHaveLength(2);
    expect(service.utilisation(roomId, day, day + DAY)).toBe(13);
    expect(service.utilisation(roomId, day, day + 7 * DAY)).toBe(2);
  });

  it('exports a booking as iCalendar', () => {
    const { service, roomId } = setup();
    const series = book(service, roomId, 'Standup', '2026-03-16T09:00', 30, STANDUP);
    const plan = book(service, roomId, 'Plan; Q2, review', '2026-03-17T10:00', 45);
    expect(service.ics(series.id).split('\r\n')).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//rooms//bookings//EN',
      'BEGIN:VEVENT',
      'UID:bk_1@rooms.example',
      'DTSTART:20260316T090000Z',
      'DTEND:20260316T093000Z',
      'SUMMARY:Standup',
      'LOCATION:Room A',
      'RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE;COUNT=6',
      'END:VEVENT',
      'END:VCALENDAR',
    ]);
    expect(service.ics(plan.id).split('\r\n')).toContain('SUMMARY:Plan\\; Q2\\, review');
    service.cancel(plan.id);
    expect(service.ics(plan.id).split('\r\n')).toContain('STATUS:CANCELLED');
  });
});
