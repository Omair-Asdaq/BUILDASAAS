import { CalendarError } from '../errors.js';
import { AU_RULE, EU_RULE, NZ_RULE, US_RULE } from './rules.js';
import type { DstRule } from './rules.js';

export interface Zone {
  readonly id: string;
  /** Minutes east of UTC outside DST. */
  readonly standardMinutes: number;
  readonly dst: DstRule | null;
  /** Abbreviations: standard, then daylight. */
  readonly abbreviations: readonly [string, string];
}

function zone(id: string, standardMinutes: number, dst: DstRule | null, standard: string, daylight = standard): Zone {
  return { id, standardMinutes, dst, abbreviations: [standard, daylight] };
}

/** The zones chronos knows. Their current rules hold for every year. */
export const ZONES: Readonly<Record<string, Zone>> = Object.fromEntries(
  [
    zone('UTC', 0, null, 'UTC'),
    zone('America/New_York', -300, US_RULE, 'EST', 'EDT'),
    zone('America/Chicago', -360, US_RULE, 'CST', 'CDT'),
    zone('America/Denver', -420, US_RULE, 'MST', 'MDT'),
    zone('America/Phoenix', -420, null, 'MST'),
    zone('America/Los_Angeles', -480, US_RULE, 'PST', 'PDT'),
    zone('America/Sao_Paulo', -180, null, '-03'),
    zone('Europe/London', 0, EU_RULE, 'GMT', 'BST'),
    zone('Europe/Berlin', 60, EU_RULE, 'CET', 'CEST'),
    zone('Europe/Paris', 60, EU_RULE, 'CET', 'CEST'),
    zone('Europe/Athens', 120, EU_RULE, 'EET', 'EEST'),
    zone('Asia/Kolkata', 330, null, 'IST'),
    zone('Asia/Tokyo', 540, null, 'JST'),
    zone('Australia/Sydney', 600, AU_RULE, 'AEST', 'AEDT'),
    zone('Australia/Brisbane', 600, null, 'AEST'),
    zone('Pacific/Auckland', 720, NZ_RULE, 'NZST', 'NZDT'),
  ].map((entry) => [entry.id, entry]),
);

export function getZone(id: string): Zone {
  const found = Object.prototype.hasOwnProperty.call(ZONES, id) ? ZONES[id] : undefined;
  if (found === undefined) {
    throw new CalendarError('unknown_zone', `chronos does not know the zone '${id}'`);
  }
  return found;
}

export function zoneIds(): string[] {
  return Object.keys(ZONES).sort();
}
