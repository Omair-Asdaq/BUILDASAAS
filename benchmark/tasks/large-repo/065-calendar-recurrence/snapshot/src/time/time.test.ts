import { describe, expect, it } from 'vitest';
import { addMonths, civilFromDays, dayOfWeek, daysFromCivil, nthWeekdayOfMonth } from './civil.js';
import { formatLocal, parseLocal } from './local.js';
import { formatInstant, formatUtc, parseInstant, resolveLocal, toInstant } from '../tz/convert.js';
import { offsetAt, transitionsIn } from '../tz/offsets.js';
import { getZone } from '../tz/zones.js';
import { clockChangeText, nextClockChange } from '../tz/describe.js';
import { hoursInDay } from '../tz/days.js';

describe('civil time', () => {
  it('counts days, weekdays and months', () => {
    expect(daysFromCivil(1970, 1, 1)).toBe(0);
    expect(civilFromDays(daysFromCivil(2024, 2, 29))).toEqual({ year: 2024, month: 2, day: 29 });
    expect(dayOfWeek({ year: 2024, month: 3, day: 10 })).toBe(0);
    expect(nthWeekdayOfMonth(2024, 3, 0, 2)).toEqual({ year: 2024, month: 3, day: 10 });
    expect(nthWeekdayOfMonth(2024, 2, 5, -1)).toEqual({ year: 2024, month: 2, day: 23 });
    expect(nthWeekdayOfMonth(2024, 2, 4, 5)).toEqual({ year: 2024, month: 2, day: 29 });
    expect(nthWeekdayOfMonth(2024, 2, 5, 5)).toBeNull();
    expect(addMonths({ year: 2024, month: 1, day: 31 }, 1)).toEqual({ year: 2024, month: 2, day: 29 });
  });

  it('reads and writes local date-times', () => {
    expect(formatLocal(parseLocal('2024-03-10 09:30'))).toBe('2024-03-10T09:30');
    expect(formatLocal(parseLocal('2024-03-10T09:30:15'))).toBe('2024-03-10T09:30:15');
    expect(() => parseLocal('2024-02-30T09:00')).toThrow(expect.objectContaining({ code: 'invalid_date' }));
  });
});

describe('zones', () => {
  it('knows each zone’s offset through the year, in both hemispheres', () => {
    const ny = getZone('America/New_York');
    expect([offsetAt(ny, Date.UTC(2024, 0, 15)), offsetAt(ny, Date.UTC(2024, 6, 15))]).toEqual([-300, -240]);
    const sydney = getZone('Australia/Sydney');
    expect([offsetAt(sydney, Date.UTC(2024, 0, 15)), offsetAt(sydney, Date.UTC(2024, 6, 15))]).toEqual([660, 600]);
    expect(offsetAt(getZone('Asia/Kolkata'), Date.UTC(2024, 6, 15))).toBe(330);
    expect(transitionsIn(ny, 2024).map((t) => formatUtc(t.instant))).toEqual(['2024-03-10T07:00:00Z', '2024-11-03T06:00:00Z']);
    expect(transitionsIn(getZone('Europe/Berlin'), 2024).map((t) => formatUtc(t.instant))).toEqual(['2024-03-31T01:00:00Z', '2024-10-27T01:00:00Z']);
    expect(() => getZone('Mars/Olympus')).toThrow(expect.objectContaining({ code: 'unknown_zone' }));
  });

  it('resolves skipped and repeated local times', () => {
    const zone = 'America/New_York';
    expect(resolveLocal(parseLocal('2024-03-10T02:30'), zone).kind).toBe('gap');
    expect(formatInstant(toInstant(parseLocal('2024-03-10T02:30'), zone), zone)).toBe('2024-03-10T03:30-04:00');
    expect(formatInstant(toInstant(parseLocal('2024-03-10T02:30'), zone, 'earlier'), zone)).toBe('2024-03-10T01:30-05:00');
    expect(() => toInstant(parseLocal('2024-03-10T02:30'), zone, 'reject')).toThrow(expect.objectContaining({ code: 'nonexistent_time' }));
    expect(formatUtc(toInstant(parseLocal('2024-11-03T01:30'), zone))).toBe('2024-11-03T05:30:00Z');
    expect(formatUtc(toInstant(parseLocal('2024-11-03T01:30'), zone, 'later'))).toBe('2024-11-03T06:30:00Z');
    expect(parseInstant('2024-03-10T09:30-04:00')).toBe(Date.UTC(2024, 2, 10, 13, 30));
  });

  it('describes clock changes and their odd-length days', () => {
    expect(clockChangeText(nextClockChange('Europe/London', Date.UTC(2024, 0, 1)) as NonNullable<ReturnType<typeof nextClockChange>>)).toBe(
      'Clocks go forward from 01:00 to 02:00 on 2024-03-31',
    );
    expect(nextClockChange('Asia/Tokyo', 0)).toBeNull();
    expect(hoursInDay({ year: 2024, month: 3, day: 10 }, 'America/New_York')).toBe(23);
    expect(hoursInDay({ year: 2024, month: 11, day: 3 }, 'America/New_York')).toBe(25);
    expect(hoursInDay({ year: 2024, month: 4, day: 7 }, 'Australia/Sydney')).toBe(25);
  });
});
