import { CalendarError } from '../errors.js';
import type { Calendar } from '../model/calendar.js';
import type { CalendarEvent } from '../model/event.js';
import type { LocalDateTime } from '../time/local.js';
import { formatLocal } from '../time/local.js';
import { toInstant, toLocal } from '../tz/convert.js';
import { offsetAt } from '../tz/offsets.js';
import { getZone } from '../tz/zones.js';

export interface Leg {
  readonly title: string;
  readonly departZone: string;
  readonly depart: LocalDateTime;
  readonly arriveZone: string;
  readonly arrive: LocalDateTime;
}

export interface LegSummary {
  readonly title: string;
  readonly elapsedMinutes: number;
  /** How far the arrival clock is ahead of the departure clock, in minutes, at arrival. */
  readonly clockShiftMinutes: number;
  readonly arrivesNextDay: boolean;
}

/** A flight's real length and the clock change it brings: departure and arrival are each on their own clock. */
export function summarizeLeg(leg: Leg): LegSummary {
  const depart = toInstant(leg.depart, leg.departZone);
  const arrive = toInstant(leg.arrive, leg.arriveZone);
  if (arrive <= depart) {
    throw new CalendarError('invalid_event', `${leg.title} arrives before it departs`);
  }
  const shift = offsetAt(getZone(leg.arriveZone), arrive) - offsetAt(getZone(leg.departZone), arrive);
  const departDay = formatLocal(leg.depart).slice(0, 10);
  const arriveDay = formatLocal(leg.arrive).slice(0, 10);
  return { title: leg.title, elapsedMinutes: Math.round((arrive - depart) / 60_000), clockShiftMinutes: shift, arrivesNextDay: arriveDay > departDay };
}

/** Puts a leg in a calendar as an event written in the departure zone, lasting the real flight time. */
export function addLeg(calendar: Calendar, leg: Leg): CalendarEvent {
  const summary = summarizeLeg(leg);
  return calendar.add({
    title: leg.title,
    zone: leg.departZone,
    start: leg.depart,
    durationMinutes: summary.elapsedMinutes,
    description: `Arrives ${formatLocal(leg.arrive)} ${leg.arriveZone}`,
  });
}

/** Where a traveller's day lands at home: the home-clock time of an instant spent abroad. */
export function homeTime(instant: number, homeZone: string): string {
  return formatLocal(toLocal(instant, homeZone));
}
