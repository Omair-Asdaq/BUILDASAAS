import { breachReport, breachesOf, type Breach } from './breaches.js';
import type { BusinessCalendar } from './calendar.js';
import type { Clock } from './clock.js';
import { Escalator, isAtRisk, type Escalation } from './escalation.js';
import { Policies, type Policy } from './policies.js';
import { evaluate, type Target, type Targets } from './sla.js';
import { TicketStore, type Status, type Ticket } from './tickets.js';

export interface SlaServiceOptions {
  readonly clock: Clock;
  readonly calendar: BusinessCalendar;
  /** Over the default policies. */
  readonly policies?: readonly Policy[];
}

export interface TicketStatus extends Targets {
  readonly ticket: Ticket;
}

export interface AtRisk {
  readonly ticketId: string;
  readonly target: Target;
}

function compareIds(a: string, b: string): number {
  return Number(a.slice(2)) - Number(b.slice(2));
}

/** The entry point: tickets, where they stand, and what needs attention. */
export class SlaService {
  readonly tickets = new TicketStore();
  readonly policies: Policies;
  private readonly clock: Clock;
  private readonly calendar: BusinessCalendar;
  private readonly escalator = new Escalator();

  constructor(options: SlaServiceOptions) {
    this.clock = options.clock;
    this.calendar = options.calendar;
    this.policies = new Policies(options.policies);
  }

  open(subject: string, priority: string): Ticket {
    return this.tickets.open(subject, priority, this.clock.now());
  }

  respond(id: string): Ticket {
    return this.tickets.respond(id, this.clock.now());
  }

  setStatus(id: string, status: Status): Ticket {
    return this.tickets.move(id, status, this.clock.now());
  }

  setPriority(id: string, priority: string): Ticket {
    return this.tickets.reprioritize(id, priority);
  }

  status(id: string): TicketStatus {
    const ticket = this.tickets.get(id);
    return { ticket, ...this.evaluate(ticket) };
  }

  /** Active targets with a quarter of their minutes or less left, the soonest deadline first; paused ones never. */
  atRisk(): AtRisk[] {
    return this.open_()
      .flatMap((ticket) => {
        const targets = this.evaluate(ticket);
        return [targets.firstResponse, targets.resolution].filter(isAtRisk).map((target) => ({ ticketId: ticket.id, target }));
      })
      .sort((a, b) => (a.target.deadline ?? 0) - (b.target.deadline ?? 0) || compareIds(a.ticketId, b.ticketId));
  }

  /** The escalations due now that were not raised before. */
  tick(): Escalation[] {
    const now = this.clock.now();
    return this.open_().flatMap((ticket) => this.escalator.check(ticket, this.evaluate(ticket), now));
  }

  /** Every breach, the latest first. */
  breaches(): Breach[] {
    return this.tickets
      .all()
      .flatMap((ticket) => breachesOf(ticket, this.evaluate(ticket)))
      .sort((a, b) => b.lateMinutes - a.lateMinutes || compareIds(a.ticketId, b.ticketId));
  }

  report(): string {
    return breachReport(this.breaches());
  }

  private evaluate(ticket: Ticket): Targets {
    return evaluate(ticket, this.policies.get(ticket.priority), this.calendar, this.clock.now());
  }

  /** The tickets not closed. */
  private open_(): Ticket[] {
    return this.tickets.all().filter((ticket) => ticket.status !== 'closed');
  }
}
