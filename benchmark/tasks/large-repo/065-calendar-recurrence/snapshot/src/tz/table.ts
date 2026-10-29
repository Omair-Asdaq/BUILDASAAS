import { formatLocal } from '../time/local.js';
import { toLocal } from './convert.js';
import { formatOffset, transitionsIn } from './offsets.js';
import { getZone } from './zones.js';

export interface OffsetPeriod {
  /** Local date-times, on the zone's clock. */
  readonly from: string;
  readonly offset: string;
  readonly abbreviation: string;
}

/** The offsets a zone goes through in a year: where each period starts and what it is called. */
export function offsetTable(zoneId: string, year: number): OffsetPeriod[] {
  const zone = getZone(zoneId);
  const transitions = transitionsIn(zone, year);
  const first = transitions[0];
  const startOffset = first === undefined ? zone.standardMinutes : first.before;
  const name = (offset: number) => (offset === zone.standardMinutes ? zone.abbreviations[0] : zone.abbreviations[1]);
  const periods: OffsetPeriod[] = [{ from: `${String(year).padStart(4, '0')}-01-01T00:00`, offset: formatOffset(startOffset), abbreviation: name(startOffset) }];
  for (const transition of transitions) {
    periods.push({ from: formatLocal(toLocal(transition.instant, zone)), offset: formatOffset(transition.after), abbreviation: name(transition.after) });
  }
  return periods;
}
