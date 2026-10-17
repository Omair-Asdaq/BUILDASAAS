import { formatMinutes, labelOf } from './format.js';
import type { TargetKind } from './policies.js';
import type { Target, Targets } from './sla.js';
import type { Ticket } from './tickets.js';

export type Level = 'warning' | 'breach';

export interface Escalation {
  readonly ticketId: string;
  readonly kind: TargetKind;
  readonly level: Level;
  readonly at: number;
  readonly message: string;
}

/** The share of a target's minutes left at which it warns. */
export const WARN_AT = 0.25;

/** Whether an active target has a quarter of its minutes or less left. */
export function isAtRisk(target: Target): boolean {
  return target.state === 'active' && target.remainingMinutes <= target.minutes * WARN_AT;
}

function levelOf(target: Target): Level | null {
  if (target.state === 'breached' && target.achievedAt === null) {
    return 'breach';
  }
  return isAtRisk(target) ? 'warning' : null;
}

function messageOf(ticket: Ticket, target: Target, level: Level): string {
  const subject = `${ticket.id} (${ticket.priority}) ${labelOf(target.kind)}`;
  return level === 'breach' ? `${subject} breached` : `${subject}: ${formatMinutes(target.remainingMinutes)} left`;
}

/** Raises each warning and each breach once per ticket and target. */
export class Escalator {
  private readonly raised = new Set<string>();

  check(ticket: Ticket, targets: Targets, now: number): Escalation[] {
    const escalations: Escalation[] = [];
    for (const target of [targets.firstResponse, targets.resolution]) {
      const level = levelOf(target);
      if (level === null) {
        continue;
      }
      const id = `${ticket.id} ${target.kind} ${level}`;
      if (this.raised.has(id)) {
        continue;
      }
      this.raised.add(id);
      escalations.push({ ticketId: ticket.id, kind: target.kind, level, at: now, message: messageOf(ticket, target, level) });
    }
    return escalations;
  }
}
