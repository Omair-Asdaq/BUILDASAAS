import type { Calendar } from '../model/calendar.js';
import { minuteOfDay } from '../time/local.js';
import { toLocal } from '../tz/convert.js';
import { commonSlots } from './availability.js';
import type { WorkingHours } from './availability.js';
import type { Interval } from './intervals.js';

export interface Attendance {
  readonly name: string;
  readonly calendars: readonly Calendar[];
  readonly hours: WorkingHours;
  /** The minute of the day (on their clock) they would most like to meet; noon when not given. */
  readonly preferredMinute?: number;
}

export interface Suggestion extends Interval {
  /** Lower is better: how far, in minutes, the slot is from each person's preferred time, added up. */
  readonly cost: number;
}

/** Common free slots, best first: the ones closest to everyone's preferred time of day. */
export function suggestTimes(people: readonly Attendance[], from: number, to: number, durationMinutes: number, limit = 5): Suggestion[] {
  const zone = people[0]?.hours.zone ?? 'UTC';
  const slots = commonSlots(people, { from, to, durationMinutes, stepMinutes: 30, zone });
  return slots
    .map((slot) => ({
      ...slot,
      cost: people.reduce((sum, person) => sum + Math.abs(minuteOfDay(toLocal(slot.start, person.hours.zone)) - (person.preferredMinute ?? 720)), 0),
    }))
    .sort((a, b) => a.cost - b.cost || a.start - b.start)
    .slice(0, limit);
}
