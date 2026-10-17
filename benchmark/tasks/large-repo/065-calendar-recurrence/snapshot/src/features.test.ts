import { describe, expect, it } from 'vitest';
import { BookingPages } from './booking/pages.js';
import { officeHours } from './schedule/availability.js';
import { goodHours } from './planner/world-clock.js';
import { ChangeLog } from './sync/changes.js';
import { Rooms } from './rooms/rooms.js';
import { at, startsIn, testCalendar } from './testing/fixtures.js';
import { parseLocal } from './time/local.js';
import { summarizeLeg } from './planner/travel.js';

describe('features', () => {
  it('opens booking slots around busy time, with buffers, and books one', () => {
    const { calendar, clock } = testCalendar('UTC');
    clock.set(at('2024-05-01T07:00'));
    calendar.add({ title: 'Busy', start: '2024-05-01T11:00', durationMinutes: 60 });
    const pages = new BookingPages(calendar, clock);
    pages.create({ id: 'intro', title: 'Intro call', durationMinutes: 30, bufferMinutes: 15, minimumNoticeMinutes: 120, horizonDays: 1, maxPerDay: null, hours: officeHours('UTC') });
    const open = startsIn(pages.openSlots('intro'), 'UTC').filter((start) => start.startsWith('2024-05-01'));
    expect(open.slice(0, 6)).toEqual(['2024-05-01T09:00+00:00', '2024-05-01T09:15+00:00', '2024-05-01T09:30+00:00', '2024-05-01T09:45+00:00', '2024-05-01T10:00+00:00', '2024-05-01T10:15+00:00']);
    expect(open).toContain('2024-05-01T12:15+00:00');
    expect(open).not.toContain('2024-05-01T10:30+00:00');
    pages.book('intro', at('2024-05-01T09:00'), { name: 'Dee', email: 'dee@example.com' });
    expect(startsIn(pages.openSlots('intro'), 'UTC')[0]).toBe('2024-05-01T09:45+00:00');
    expect(() => pages.book('intro', at('2024-05-01T09:00'), { name: 'Eve', email: 'eve@example.com' })).toThrow(expect.objectContaining({ code: 'invalid_request' }));
  });

  it('plans across zones and travel', () => {
    const hours = goodHours(
      [
        { name: 'ny', hours: officeHours('America/New_York') },
        { name: 'london', hours: officeHours('Europe/London') },
      ],
      at('2024-05-01T00:00'),
      at('2024-05-02T00:00'),
    );
    expect(startsIn(hours.map((start) => ({ start })), 'UTC')).toEqual(['2024-05-01T13:00+00:00', '2024-05-01T14:00+00:00', '2024-05-01T15:00+00:00']);
    expect(
      summarizeLeg({ title: 'NYC-LHR', departZone: 'America/New_York', depart: parseLocal('2024-05-01T19:00'), arriveZone: 'Europe/London', arrive: parseLocal('2024-05-02T07:00') }),
    ).toEqual({ title: 'NYC-LHR', elapsedMinutes: 420, clockShiftMinutes: 300, arrivesNextDay: true });
  });

  it('logs changes for sync and books rooms', () => {
    const { calendar, clock } = testCalendar();
    const log = new ChangeLog(calendar);
    const token = log.token;
    const event = calendar.add({ title: 'A', start: '2024-05-01T09:00' });
    calendar.add({ title: 'B', start: '2024-05-01T10:00' });
    calendar.remove(event.id);
    expect(log.since(token)).toEqual({ token: 'sync-3', changed: ['ev-2'], removed: ['ev-1'] });
    const rooms = new Rooms(clock);
    rooms.add('small', 'Small', 4, 'UTC');
    rooms.add('large', 'Large', 12, 'UTC');
    rooms.book('small', 'Huddle', parseLocal('2024-05-01T09:00'), 30, 3);
    expect(rooms.find(3, at('2024-05-01T09:00'), at('2024-05-01T09:30')).map((room) => room.id)).toEqual(['large']);
    expect(() => rooms.book('large', 'All hands', parseLocal('2024-05-01T10:00'), 60, 20)).toThrow(expect.objectContaining({ code: 'invalid_request' }));
  });
});
