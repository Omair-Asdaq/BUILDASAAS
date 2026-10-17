import { SlaError } from './errors.js';
import { isPriority, type Priority } from './policies.js';

export const STATUSES = ['open', 'pending', 'solved', 'closed'] as const;
export type Status = (typeof STATUSES)[number];

const MOVES: Readonly<Record<Status, readonly Status[]>> = {
  open: ['pending', 'solved'],
  pending: ['open', 'solved'],
  solved: ['closed'],
  closed: [],
};

export interface StatusChange {
  readonly at: number;
  readonly from: Status;
  readonly to: Status;
}

export interface Ticket {
  readonly id: string;
  readonly subject: string;
  readonly priority: Priority;
  readonly status: Status;
  readonly createdAt: number;
  /** The first response; later ones change nothing. */
  readonly firstResponseAt: number | null;
  readonly solvedAt: number | null;
  /** Every status change, oldest first. */
  readonly history: readonly StatusChange[];
}

export function canMove(from: Status, to: Status): boolean {
  return MOVES[from].includes(to);
}

/** Tickets by id: `T-1` upwards. */
export class TicketStore {
  private readonly tickets = new Map<string, Ticket>();
  private nextId = 1;

  open(subject: string, priority: string, at: number): Ticket {
    if (subject.trim() === '') {
      throw new SlaError('invalid_ticket', 'a ticket needs a subject');
    }
    if (!isPriority(priority)) {
      throw new SlaError('invalid_ticket', `'${priority}' is not a priority`);
    }
    const ticket: Ticket = {
      id: `T-${String(this.nextId)}`,
      subject,
      priority,
      status: 'open',
      createdAt: at,
      firstResponseAt: null,
      solvedAt: null,
      history: [],
    };
    this.nextId += 1;
    return this.save(ticket);
  }

  get(id: string): Ticket {
    const ticket = this.tickets.get(id);
    if (ticket === undefined) {
      throw new SlaError('unknown_ticket', `there is no ticket ${id}`);
    }
    return ticket;
  }

  /** Records the first response; a later one changes nothing. */
  respond(id: string, at: number): Ticket {
    const ticket = this.get(id);
    if (ticket.status === 'closed') {
      throw new SlaError('invalid_transition', `${id} is closed`);
    }
    return ticket.firstResponseAt === null ? this.save({ ...ticket, firstResponseAt: at }) : ticket;
  }

  move(id: string, to: Status, at: number): Ticket {
    const ticket = this.get(id);
    if (!canMove(ticket.status, to)) {
      throw new SlaError('invalid_transition', `${id} cannot go from ${ticket.status} to ${to}`);
    }
    return this.save({
      ...ticket,
      status: to,
      solvedAt: to === 'solved' ? at : ticket.solvedAt,
      history: [...ticket.history, { at, from: ticket.status, to }],
    });
  }

  reprioritize(id: string, priority: string): Ticket {
    const ticket = this.get(id);
    if (!isPriority(priority)) {
      throw new SlaError('invalid_ticket', `'${priority}' is not a priority`);
    }
    return this.save({ ...ticket, priority });
  }

  all(): Ticket[] {
    return [...this.tickets.values()];
  }

  private save(ticket: Ticket): Ticket {
    this.tickets.set(ticket.id, ticket);
    return ticket;
  }
}
