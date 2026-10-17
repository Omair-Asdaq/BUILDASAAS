import { describe, expect, it } from 'vitest';
import { ManualClock } from '../clock.js';
import { holidays } from '../holidays/holidays.js';
import { at, testCalendar } from '../testing/fixtures.js';
import { exportCalendar } from './export.js';
import { importCalendar } from './import.js';
import { escapeText, fold, formatDuration, parseDuration, unescapeText, unfold } from './lines.js';
import { validateIcal } from './validate.js';

describe('iCalendar', () => {
  it('escapes, folds and reads durations', () => {
    expect(unescapeText(escapeText('a; b, c\\d\ne'))).toBe('a; b, c\\d\ne');
    const long = `DESCRIPTION:${'x'.repeat(200)}`;
    expect(fold(long).split('\r\n').every((line) => line.length <= 75)).toBe(true);
    expect(unfold(fold(long))).toEqual([long]);
    expect([parseDuration('PT1H30M'), parseDuration('P2D'), parseDuration('P1W'), parseDuration('-PT15M')]).toEqual([90, 2880, 10_080, -15]);
    expect([formatDuration(90), formatDuration(1440), formatDuration(45)]).toEqual(['PT1H30M', 'P1D', 'PT45M']);
  });

  it('exports and imports a calendar with the same occurrences', () => {
    const { calendar, clock } = testCalendar('Asia/Kolkata');
    calendar.add({ title: 'Sync, weekly', start: '2024-05-06T10:00', durationMinutes: 45, recurrence: 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6', reminders: [15], location: 'Room; 2' });
    calendar.add({ title: 'Offsite', start: '2024-05-10T00:00', allDay: true, durationMinutes: 2880, busy: false });
    calendar.add({ title: 'Review', start: '2024-05-08T16:30', zone: 'Europe/Berlin', organizer: 'ann@example.com', attendees: ['bo@example.com'] });
    const text = exportCalendar(calendar);
    expect(validateIcal(text)).toEqual([]);
    expect(text).toContain('RRULE:FREQ=WEEKLY;COUNT=6;BYDAY=MO,WE');
    expect(text).toContain('DTSTART;TZID=Asia/Kolkata:20240506T100000');
    const copy = importCalendar(text, new ManualClock(clock.now()));
    const window = [at('2024-05-01T00:00'), at('2024-06-30T00:00')] as const;
    const shape = (c: typeof calendar) => c.occurrences(...window).map((o) => [o.title, o.start, o.end, o.allDay]);
    expect(shape(copy)).toEqual(shape(calendar));
    expect(copy.events()[0]).toMatchObject({ location: 'Room; 2', reminders: [15] });
  });

  it('knows each region’s holidays', () => {
    expect(holidays('US', 2024).map((h) => h.date)).toEqual(['2024-01-01', '2024-01-15', '2024-05-27', '2024-07-04', '2024-09-02', '2024-11-28', '2024-12-25']);
    expect(holidays('US', 2026).find((h) => h.name === 'Independence Day')?.date).toBe('2026-07-03');
    expect(holidays('UK', 2024).slice(1, 3)).toEqual([
      { date: '2024-03-29', name: 'Good Friday' },
      { date: '2024-04-01', name: 'Easter Monday' },
    ]);
  });
});
