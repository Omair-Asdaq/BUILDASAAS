import { addBusinessMinutes, businessMinutesBetween } from './business.js';
import { AROUND_THE_CLOCK, type BusinessCalendar } from './calendar.js';
import type { Policy, TargetKind } from './policies.js';
import type { Ticket } from './tickets.js';

export type TargetState = 'active' | 'met' | 'breached';

export interface Target {
  readonly kind: TargetKind;
  /** The target's length. */
  readonly minutes: number;
  readonly state: TargetState;
  /** When the target falls due. */
  readonly deadline: number;
  /** When it was achieved: the first response, or the solve; null until then. */
  readonly achievedAt: number | null;
  /** Minutes counted against the target, until it was achieved or until now. */
  readonly elapsedMinutes: number;
  /** Minutes left while active; 0 otherwise. */
  readonly remainingMinutes: number;
}

export interface Targets {
  readonly firstResponse: Target;
  readonly resolution: Target;
}

/** The calendar a policy's clock runs on. */
export function clockFor(policy: Policy, calendar: BusinessCalendar): BusinessCalendar {
  return policy.businessHours ? calendar : AROUND_THE_CLOCK;
}

function target(
  kind: TargetKind,
  minutes: number,
  achievedAt: number | null,
  createdAt: number,
  calendar: BusinessCalendar,
  now: number,
): Target {
  const deadline = addBusinessMinutes(calendar, createdAt, minutes);
  const elapsedMinutes = businessMinutesBetween(calendar, createdAt, achievedAt ?? now);
  let state: TargetState;
  if (achievedAt !== null) {
    state = achievedAt <= deadline ? 'met' : 'breached';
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
    remainingMinutes: state === 'active' ? minutes - elapsedMinutes : 0,
  };
}

/** Where a ticket stands against its policy's targets at `now`. */
export function evaluate(ticket: Ticket, policy: Policy, calendar: BusinessCalendar, now: number): Targets {
  const clock = clockFor(policy, calendar);
  return {
    firstResponse: target('first_response', policy.firstResponseMinutes, ticket.firstResponseAt, ticket.createdAt, clock, now),
    resolution: target('resolution', policy.resolutionMinutes, ticket.solvedAt, ticket.createdAt, clock, now),
  };
}
