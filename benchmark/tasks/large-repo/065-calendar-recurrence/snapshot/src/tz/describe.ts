import { MINUTE_MS } from '../time/civil.js';
import { formatLocal, fromNaiveMs, naiveMs } from '../time/local.js';
import { toLocal } from '../tz/convert.js';
import { transitionsIn } from './offsets.js';
import type { Transition } from './offsets.js';
import { getZone } from './zones.js';

export interface ClockChange {
  readonly instant: number;
  /** The wall clock just before the change, and what it jumps to. */
  readonly from: string;
  readonly to: string;
  readonly direction: 'forward' | 'back';
}

function describe(zoneId: string, transition: Transition): ClockChange {
  // The old clock's reading at the change: a minute before it, plus that minute on the same clock.
  const before = fromNaiveMs(naiveMs(toLocal(transition.instant - MINUTE_MS, zoneId)) + MINUTE_MS);
  return {
    instant: transition.instant,
    from: formatLocal(before),
    to: formatLocal(toLocal(transition.instant, zoneId)),
    direction: transition.after > transition.before ? 'forward' : 'back',
  };
}

/** The next clock change in a zone after an instant, within ten years; `null` for a zone without DST. */
export function nextClockChange(zoneId: string, after: number): ClockChange | null {
  const zone = getZone(zoneId);
  if (zone.dst === null) {
    return null;
  }
  const year = new Date(after).getUTCFullYear();
  for (let offset = 0; offset < 10; offset += 1) {
    for (const transition of transitionsIn(zone, year + offset)) {
      if (transition.instant > after) {
        return describe(zoneId, transition);
      }
    }
  }
  return null;
}

/** "Clocks go forward from 02:00 to 03:00 on 2024-03-10". */
export function clockChangeText(change: ClockChange): string {
  return `Clocks go ${change.direction} from ${change.from.slice(11)} to ${change.to.slice(11)} on ${change.to.slice(0, 10)}`;
}
