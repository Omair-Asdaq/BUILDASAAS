import { CalendarError } from '../errors.js';
import { MINUTE_MS } from '../time/civil.js';
import { formatLocal, fromNaiveMs, naiveMs } from '../time/local.js';
import type { LocalDateTime } from '../time/local.js';
import { formatOffset, offsetAt } from './offsets.js';
import { getZone } from './zones.js';
import type { Zone } from './zones.js';

/** What to do with a local time that a DST change skips (a gap) or repeats (an overlap). */
export type Disambiguation = 'compatible' | 'earlier' | 'later' | 'reject';

export interface Resolution {
  readonly kind: 'unique' | 'gap' | 'overlap';
  /** The instants the local time can mean: one, none (a gap) or two (an overlap), earliest first. */
  readonly instants: readonly number[];
}

function zoneOf(zone: Zone | string): Zone {
  return typeof zone === 'string' ? getZone(zone) : zone;
}

/** Every instant a local time can mean in a zone. */
export function resolveLocal(local: LocalDateTime, zoneOrId: Zone | string): Resolution {
  const zone = zoneOf(zoneOrId);
  const naive = naiveMs(local);
  const offsets = zone.dst === null ? [zone.standardMinutes] : [zone.standardMinutes, zone.standardMinutes + zone.dst.saveMinutes];
  const instants = offsets.map((offset) => naive - offset * MINUTE_MS).filter((instant, index) => offsetAt(zone, instant) === offsets[index]);
  const sorted = [...new Set(instants)].sort((a, b) => a - b);
  return { kind: sorted.length === 0 ? 'gap' : sorted.length === 1 ? 'unique' : 'overlap', instants: sorted };
}

/**
 * The instant a local time means in a zone. In a gap, `compatible` and `later` move forward by the gap's
 * length (02:30 becomes 03:30), `earlier` back by it; in an overlap, `compatible` and `earlier` take the
 * first, `later` the second. `reject` refuses both.
 */
export function toInstant(local: LocalDateTime, zoneOrId: Zone | string, disambiguation: Disambiguation = 'compatible'): number {
  const zone = zoneOf(zoneOrId);
  const resolution = resolveLocal(local, zone);
  if (resolution.kind === 'unique') {
    return resolution.instants[0] as number;
  }
  if (resolution.kind === 'overlap') {
    if (disambiguation === 'reject') {
      throw new CalendarError('ambiguous_time', `${formatLocal(local)} happens twice in ${zone.id}`);
    }
    return (disambiguation === 'later' ? resolution.instants[1] : resolution.instants[0]) as number;
  }
  if (disambiguation === 'reject') {
    throw new CalendarError('nonexistent_time', `${formatLocal(local)} does not happen in ${zone.id}`);
  }
  // A gap only opens when clocks go forward: read the time on the clock from before the change.
  const daylight = zone.standardMinutes + (zone.dst?.saveMinutes ?? 0);
  const offset = disambiguation === 'earlier' ? daylight : zone.standardMinutes;
  return naiveMs(local) - offset * MINUTE_MS;
}

export function toLocal(instant: number, zoneOrId: Zone | string): LocalDateTime {
  const zone = zoneOf(zoneOrId);
  return fromNaiveMs(instant + offsetAt(zone, instant) * MINUTE_MS);
}

/** `2024-03-10T09:30-04:00`. */
export function formatInstant(instant: number, zoneOrId: Zone | string): string {
  const zone = zoneOf(zoneOrId);
  return `${formatLocal(toLocal(instant, zone))}${formatOffset(offsetAt(zone, instant))}`;
}

/** `2024-03-10T13:30:00Z`. */
export function formatUtc(instant: number): string {
  return new Date(instant).toISOString().replace(/\.000Z$/, 'Z');
}

/** Parses an ISO instant with an offset (`2024-03-10T09:30-04:00`, `...Z`). */
export function parseInstant(text: string): number {
  const ms = Date.parse(text.trim());
  if (!Number.isFinite(ms) || !/(Z|[+-]\d{2}:\d{2})$/.test(text.trim())) {
    throw new CalendarError('invalid_date', `'${text}' is not an instant with an offset`);
  }
  return ms;
}
