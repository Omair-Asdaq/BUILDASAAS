import { describe, expect, it } from 'vitest';
import { dueReminders, reminderText } from '../notify/reminders.js';
import { attendance, quorum, respond } from '../people/invitations.js';
import { at, startsIn, testCalendar } from '../testing/fixtures.js';
import { agenda } from '../views/agenda.js';
import { availableSlots, officeHours } from './availability.js';
import { conflicts } from './conflicts.js';
import { freeBusy } from './freebusy.js';

describe('built on occurrences', () => {
  it('works out free/busy and conflicts', () => {
    const { calendar } = testCalendar();
    calendar.add({ title: 'A', start: '2024-05-01T09:00', durationMinutes: 60 });
    calendar.add({ title: 'B', start: '2024-05-01T09:30', durationMinutes: 60 });
    calendar.add({ title: 'Note', start: '2024-05-01T12:00', busy: false });
    const summary = freeBusy([calendar], at('2024-05-01T08:00'), at('2024-05-01T13:00'));
    expect(summary).toMatchObject({ busyMinutes: 90, freeMinutes: 210 });
    expect(conflicts([calendar], at('2024-05-01T00:00'), at('2024-05-02T00:00')).map((c) => [c.first.title, c.second.title, c.overlapMinutes])).toEqual([['A', 'B', 30]]);
  });

  it('offers slots inside working hours, on the hours’ own clock', () => {
    const { calendar } = testCalendar('America/New_York');
    calendar.add({ title: 'Busy', start: '2024-05-01T10:00', durationMinutes: 90, zone: 'America/New_York' });
    const slots = availableSlots([calendar], {
      from: at('2024-05-01T08:00', 'America/New_York'),
      to: at('2024-05-01T13:00', 'America/New_York'),
      durationMinutes: 60,
      stepMinutes: 30,
      hours: officeHours('America/New_York'),
    });
    expect(startsIn(slots, 'America/New_York')).toEqual(['2024-05-01T09:00-04:00', '2024-05-01T11:30-04:00', '2024-05-01T12:00-04:00']);
  });

  it('finds reminders that come due and words them', () => {
    const { calendar } = testCalendar();
    calendar.add({ title: 'Standup', start: '2024-05-01T09:00', durationMinutes: 15, reminders: [10, 60] });
    const due = dueReminders([calendar], at('2024-05-01T08:30'), at('2024-05-01T09:00'));
    expect(due.map((r) => [r.minutesBefore, reminderText(r)])).toEqual([[10, 'Standup in 10 minutes']]);
    expect(dueReminders([calendar], at('2024-05-01T07:00'), at('2024-05-01T09:00')).map((r) => r.minutesBefore)).toEqual([60, 10]);
  });

  it('lays out an agenda on the viewer’s clock', () => {
    const { calendar } = testCalendar('Europe/London');
    calendar.add({ title: 'Call with Tokyo', start: '2024-05-01T08:00', zone: 'Asia/Tokyo', durationMinutes: 30 });
    calendar.add({ title: 'Lunch', start: '2024-05-01T12:00', zone: 'Europe/London' });
    expect(agenda([calendar], at('2024-04-30T00:00'), at('2024-05-02T00:00'), 'Europe/London')).toBe('Wed 2024-05-01\n  00:00-00:30 Call with Tokyo\n  12:00-13:00 Lunch');
  });

  it('tracks answers to invitations', () => {
    const { calendar } = testCalendar();
    const event = calendar.add({ title: 'Planning', start: '2024-05-01T09:00', organizer: 'ann@example.com', attendees: ['bo@example.com', { email: 'cy@example.com', optional: true }] });
    respond(calendar, event.id, 'BO@example.com', 'accepted');
    expect(attendance(calendar.get(event.id))).toEqual({ 'needs-action': 1, accepted: 1, declined: 0, tentative: 0 });
    expect(quorum(calendar.get(event.id))).toBe(true);
    expect(() => respond(calendar, event.id, 'zed@example.com', 'accepted')).toThrow(expect.objectContaining({ code: 'not_found' }));
  });
});
