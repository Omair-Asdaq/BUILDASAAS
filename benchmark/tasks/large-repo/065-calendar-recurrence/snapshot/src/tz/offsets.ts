import { MINUTE_MS, civilFromDays } from '../time/civil.js';
import { DAY_MS } from '../time/civil.js';
import { southern, transitionInstant } from './rules.js';
import type { Zone } from './zones.js';

export interface Transition {
  readonly instant: number;
  readonly before: number;
  readonly after: number;
}

/** The DST changes of a zone in a calendar year, in order. */
export function transitionsIn(zone: Zone, year: number): Transition[] {
  if (zone.dst === null) {
    return [];
  }
  const standard = zone.standardMinutes;
  const daylight = standard + zone.dst.saveMinutes;
  const start = { instant: transitionInstant(zone.dst.start, year, standard, standard), before: standard, after: daylight };
  const end = { instant: transitionInstant(zone.dst.end, year, standard, daylight), before: daylight, after: standard };
  return [start, end].sort((a, b) => a.instant - b.instant);
}

/** The zone's offset from UTC, in minutes, at an instant. */
export function offsetAt(zone: Zone, instant: number): number {
  if (zone.dst === null) {
    return zone.standardMinutes;
  }
  const year = civilFromDays(Math.floor((instant + zone.standardMinutes * MINUTE_MS) / DAY_MS)).year;
  const standard = zone.standardMinutes;
  const daylight = standard + zone.dst.saveMinutes;
  const start = transitionInstant(zone.dst.start, year, standard, standard);
  const end = transitionInstant(zone.dst.end, year, standard, daylight);
  const inDst = southern(zone.dst) ? instant >= start || instant < end : instant >= start && instant < end;
  return inDst ? daylight : standard;
}

export function isDst(zone: Zone, instant: number): boolean {
  return offsetAt(zone, instant) !== zone.standardMinutes;
}

export function abbreviationAt(zone: Zone, instant: number): string {
  return isDst(zone, instant) ? zone.abbreviations[1] : zone.abbreviations[0];
}

/** `+05:30`, `-04:00`, `Z` for zero when `zulu`. */
export function formatOffset(minutes: number, zulu = false): string {
  if (minutes === 0 && zulu) {
    return 'Z';
  }
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}
