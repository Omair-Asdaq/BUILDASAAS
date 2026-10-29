import { describe, expect, it } from 'vitest';
import { at, startsIn, testCalendar } from '../testing/fixtures.js';
import { formatRule, parseRule } from './recurrence.js';

describe('events and occurrences', () => {
  it('finds single events that overlap a window, in order', () => {
    const { calendar } = testCalendar();
    calendar.add({ title: 'B', start: '2024-05-01T10:00', durationMinutes: 60 });
    calendar.add({ title: 'A', start: '2024-05-01T09:00', durationMinutes: 90 });
    calendar.add({ title: 'Later', start: '2024-05-02T09:00' });
    const found = calendar.occurrences(at('2024-05-01T10:00'), at('2024-05-01T12:00'));
    expect(found.map((o) => o.title)).toEqual(['A', 'B']);
    expect(calendar.occurrences(at('2024-05-01T10:29'), at('2024-05-01T11:00')).map((o) => o.title)).toEqual(['A', 'B']);
    expect(calendar.occurrences(at('2024-05-01T10:30'), at('2024-05-01T11:00')).map((o) => o.title)).toEqual(['B']);
    expect(calendar.occurrences(at('2024-05-01T11:00'), at('2024-05-02T09:00')).map((o) => o.title)).toEqual([]);
  });

  it('repeats daily and weekly rules with counts, intervals and end dates', () => {
    const { calendar } = testCalendar('Asia/Tokyo');
    calendar.add({ title: 'Daily', start: '2024-05-01T09:00', recurrence: 'FREQ=DAILY;INTERVAL=2;COUNT=3' });
    calendar.add({ title: 'Weekly', start: '2024-05-06T14:00', recurrence: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;COUNT=4' });
    calendar.add({ title: 'Until', start: '2024-05-01T08:00', recurrence: 'FREQ=WEEKLY;UNTIL=20240515T000000Z' });
    const window = calendar.occurrences(at('2024-05-01T00:00', 'Asia/Tokyo'), at('2024-06-30T00:00', 'Asia/Tokyo'));
    const of = (title: string) => startsIn(window.filter((o) => o.title === title), 'Asia/Tokyo');
    expect(of('Daily')).toEqual(['2024-05-01T09:00+09:00', '2024-05-03T09:00+09:00', '2024-05-05T09:00+09:00']);
    expect(of('Weekly')).toEqual(['2024-05-06T14:00+09:00', '2024-05-09T14:00+09:00', '2024-05-20T14:00+09:00', '2024-05-23T14:00+09:00']);
    expect(of('Until')).toEqual(['2024-05-01T08:00+09:00', '2024-05-08T08:00+09:00', '2024-05-15T08:00+09:00']);
  });

  it('reads and writes rules, and refuses what it cannot read', () => {
    expect(formatRule(parseRule('freq=weekly;byday=MO,WE;interval=2;count=4'))).toBe('FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=MO,WE');
    expect(formatRule(parseRule('FREQ=DAILY;UNTIL=20240301T120000Z'))).toBe('FREQ=DAILY;UNTIL=20240301T120000Z');
    for (const bad of ['FREQ=HOURLY', 'FREQ=DAILY;COUNT=2;UNTIL=20240101T000000Z', 'FREQ=DAILY;INTERVAL=0', 'FREQ=WEEKLY;BYDAY=XX', 'COUNT=3']) {
      expect(() => parseRule(bad)).toThrow(expect.objectContaining({ code: 'invalid_rule' }));
    }
  });

  it('checks events and keeps the rest of an event when part of it changes', () => {
    const { calendar } = testCalendar('Europe/Berlin');
    expect(() => calendar.add({ title: ' ', start: '2024-05-01T09:00' })).toThrow(expect.objectContaining({ code: 'invalid_event' }));
    expect(() => calendar.add({ title: 'x', start: '2024-05-01T09:00', zone: 'Nowhere/Place' })).toThrow(expect.objectContaining({ code: 'unknown_zone' }));
    expect(() => calendar.add({ title: 'x', start: '2024-05-01T09:00', allDay: true })).toThrow(expect.objectContaining({ code: 'invalid_event' }));
    const event = calendar.add({ title: 'Review', start: '2024-05-01T09:00', location: 'Room 1', reminders: [10, 30, 10] });
    expect(event).toMatchObject({ zone: 'Europe/Berlin', durationMinutes: 60, reminders: [30, 10], busy: true });
    expect(calendar.update(event.id, { durationMinutes: 30 })).toMatchObject({ title: 'Review', location: 'Room 1', durationMinutes: 30 });
    calendar.remove(event.id);
    expect(() => calendar.get(event.id)).toThrow(expect.objectContaining({ code: 'not_found' }));
  });
});
