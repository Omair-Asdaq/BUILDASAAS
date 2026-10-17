import type { Calendar } from '../model/calendar.js';
import { HOUR_MS } from '../time/civil.js';
import { formatLocal } from '../time/local.js';
import { toLocal } from '../tz/convert.js';
import { busyIntervals } from '../schedule/freebusy.js';
import { workingIntervals } from '../schedule/availability.js';
import type { WorkingHours } from '../schedule/availability.js';

export interface Participant {
  readonly name: string;
  readonly hours: WorkingHours;
  readonly calendars?: readonly Calendar[];
}

export interface PlannerRow {
  /** The hour's start instant. */
  readonly start: number;
  /** Each participant's local time, and whether they are working and free then. */
  readonly local: readonly { readonly name: string; readonly time: string; readonly working: boolean; readonly free: boolean }[];
  readonly everyone: boolean;
}

/** Hour by hour over `[from, to)`: where each participant's clock stands, and whether the hour suits them all. */
export function plannerRows(participants: readonly Participant[], from: number, to: number): PlannerRow[] {
  const work = participants.map((participant) => workingIntervals(participant.hours, from, to));
  const busy = participants.map((participant) => busyIntervals(participant.calendars ?? [], from, to));
  const rows: PlannerRow[] = [];
  for (let start = from; start < to; start += HOUR_MS) {
    const end = start + HOUR_MS;
    const local = participants.map((participant, index) => ({
      name: participant.name,
      time: formatLocal(toLocal(start, participant.hours.zone)).slice(11),
      working: (work[index] ?? []).some((interval) => interval.start <= start && interval.end >= end),
      free: !(busy[index] ?? []).some((interval) => interval.start < end && interval.end > start),
    }));
    rows.push({ start, local, everyone: local.every((entry) => entry.working && entry.free) });
  }
  return rows;
}

/** The hours that suit everyone. */
export function goodHours(participants: readonly Participant[], from: number, to: number): number[] {
  return plannerRows(participants, from, to)
    .filter((row) => row.everyone)
    .map((row) => row.start);
}
