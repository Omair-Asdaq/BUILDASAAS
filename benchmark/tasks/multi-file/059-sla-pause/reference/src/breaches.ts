import { formatMinutes, formatTime, labelOf } from './format.js';
import type { Priority, TargetKind } from './policies.js';
import type { Targets } from './sla.js';
import type { Ticket } from './tickets.js';

export interface Breach {
  readonly ticketId: string;
  readonly priority: Priority;
  readonly kind: TargetKind;
  readonly deadline: number;
  /** The target's elapsed minutes, paused ones left out, less its minutes. */
  readonly lateMinutes: number;
}

export function breachesOf(ticket: Ticket, targets: Targets): Breach[] {
  return [targets.firstResponse, targets.resolution].flatMap((target) =>
    target.state === 'breached' && target.deadline !== null
      ? [
          {
            ticketId: ticket.id,
            priority: ticket.priority,
            kind: target.kind,
            deadline: target.deadline,
            lateMinutes: target.elapsedMinutes - target.minutes,
          },
        ]
      : [],
  );
}

/** `T-1  high  resolution  due 2026-03-17 10:00  4h late`, one line per breach. */
export function breachReport(breaches: readonly Breach[]): string {
  return breaches
    .map(
      (breach) =>
        `${breach.ticketId}  ${breach.priority}  ${labelOf(breach.kind)}  due ${formatTime(breach.deadline)}  ${formatMinutes(breach.lateMinutes)} late`,
    )
    .join('\n');
}
