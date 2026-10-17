import { addBusinessMinutes, businessMinutesBetween } from './business.js';
import { AROUND_THE_CLOCK, type BusinessCalendar } from './calendar.js';
import type { Policy, TargetKind } from './policies.js';
import type { Ticket } from './tickets.js';

export type TargetState = 'active' | 'paused' | 'met' | 'breached';

export interface Target {
  readonly kind: TargetKind;
  /** The target's length. */
  readonly minutes: number;
  readonly state: TargetState;
  /** When the target falls due; null while it is paused. */
  readonly deadline: number | null;
  /** When it was achieved: the first response, or the solve; null until then. */
  readonly achievedAt: number | null;
  /** Minutes counted against the target, paused ones left out, until it was achieved or until now. */
  readonly elapsedMinutes: number;
  /** Minutes paused, until it was achieved or until now. */
  readonly pausedMinutes: number;
  /** Minutes left while active or paused; 0 otherwise. */
  readonly remainingMinutes: number;
}

export interface Targets {
  readonly firstResponse: Target;
  readonly resolution: Target;
}

interface Interval {
  readonly start: number;
  readonly end: number;
}

/** The calendar a policy's clock runs on. */
export function clockFor(policy: Policy, calendar: BusinessCalendar): BusinessCalendar {
  return policy.businessHours ? calendar : AROUND_THE_CLOCK;
}

/** The times a ticket was pending, up to `until`; a pause still going ends at `until`. */
function pausesOf(ticket: Ticket, until: number): Interval[] {
  const pauses: Interval[] = [];
  let start: number | null = null;
  for (const change of ticket.history) {
    if (change.at > until) {
      break;
    }
    if (change.to === 'pending') {
      start = change.at;
    } else if (change.from === 'pending' && start !== null) {
      pauses.push({ start, end: change.at });
      start = null;
    }
  }
  if (start !== null) {
    pauses.push({ start, end: until });
  }
  return pauses;
}

/** When the counted minutes reach the target, skipping the pauses; null when it is paused before then. */
function deadlineOf(
  calendar: BusinessCalendar,
  createdAt: number,
  minutes: number,
  pauses: readonly Interval[],
  pausedNow: boolean,
): number | null {
  let budget = minutes;
  let from = createdAt;
  for (const pause of pauses) {
    const available = businessMinutesBetween(calendar, from, pause.start);
    if (available >= budget) {
      return addBusinessMinutes(calendar, from, budget);
    }
    budget -= available;
    from = pause.end;
  }
  return pausedNow ? null : addBusinessMinutes(calendar, from, budget);
}

function target(
  kind: TargetKind,
  minutes: number,
  achievedAt: number | null,
  createdAt: number,
  calendar: BusinessCalendar,
  now: number,
  pauses: readonly Interval[],
  pausedNow: boolean,
): Target {
  const deadline = deadlineOf(calendar, createdAt, minutes, pauses, pausedNow);
  const pausedMinutes = pauses.reduce((total, pause) => total + businessMinutesBetween(calendar, pause.start, pause.end), 0);
  const elapsedMinutes = businessMinutesBetween(calendar, createdAt, achievedAt ?? now) - pausedMinutes;
  let state: TargetState;
  if (achievedAt !== null) {
    state = deadline !== null && achievedAt <= deadline ? 'met' : 'breached';
  } else if (deadline === null) {
    state = 'paused';
  } else {
    state = now > deadline ? 'breached' : 'active';
  }
  return {
    kind,
    minutes,
    state,
    deadline,
    achievedAt,
    elapsedMinutes,
    pausedMinutes,
    remainingMinutes: state === 'active' || state === 'paused' ? minutes - elapsedMinutes : 0,
  };
}

/** Where a ticket stands against its policy's targets at `now`; the resolution clock pauses while it is pending. */
export function evaluate(ticket: Ticket, policy: Policy, calendar: BusinessCalendar, now: number): Targets {
  const clock = clockFor(policy, calendar);
  const pausedNow = ticket.solvedAt === null && ticket.status === 'pending';
  return {
    firstResponse: target('first_response', policy.firstResponseMinutes, ticket.firstResponseAt, ticket.createdAt, clock, now, [], false),
    resolution: target(
      'resolution',
      policy.resolutionMinutes,
      ticket.solvedAt,
      ticket.createdAt,
      clock,
      now,
      pausesOf(ticket, ticket.solvedAt ?? now),
      pausedNow,
    ),
  };
}
