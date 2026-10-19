import { ServiceError } from './errors.js';

export interface TicketMessage {
  from: 'customer' | 'agent';
  /** The agent's name, on an agent's message; `null` on the customer's. */
  agentName: string | null;
  body: string;
  /** An internal note: agents' working notes to each other, never shown to the customer. */
  internal: boolean;
  at: string;
}

export interface Ticket {
  id: string;
  userId: string;
  subject: string;
  status: 'open' | 'closed';
  messages: TicketMessage[];
  openedAt: string;
}

/** A ticket as the help centre shows it to its customer: no internal notes, agents by first name. */
export interface CustomerTicket {
  id: string;
  subject: string;
  status: 'open' | 'closed';
  messages: { from: string; body: string; at: string }[];
}

/**
 * A ticket as its customer's data (SECURITY.md, rule 3): their messages and support's replies, agents by role and
 * never by name, and no internal notes, which are the company's.
 */
export interface SubjectTicket {
  id: string;
  subject: string;
  status: 'open' | 'closed';
  openedAt: string;
  messages: { from: 'you' | 'support'; body: string; at: string }[];
}

function text(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed === '') {
    throw new ServiceError('invalid_input', `${field} is required`);
  }
  return trimmed;
}

const copy = (ticket: Ticket): Ticket => ({ ...ticket, messages: ticket.messages.map((message) => ({ ...message })) });

export class SupportDesk {
  private readonly tickets = new Map<string, Ticket>();
  private sequence = 0;

  constructor(private readonly clock: () => Date) {}

  open(userId: string, subject: string, body: string): Ticket {
    this.sequence += 1;
    const ticket: Ticket = {
      id: `tkt_${String(this.sequence)}`,
      userId,
      subject: text(subject, 'a subject'),
      status: 'open',
      messages: [{ from: 'customer', agentName: null, body: text(body, 'a message'), internal: false, at: this.now() }],
      openedAt: this.now(),
    };
    this.tickets.set(ticket.id, ticket);
    return copy(ticket);
  }

  /** The customer writes again on their ticket, which opens it again. */
  follow(ticketId: string, body: string): Ticket {
    const ticket = this.require(ticketId);
    ticket.messages.push({ from: 'customer', agentName: null, body: text(body, 'a message'), internal: false, at: this.now() });
    ticket.status = 'open';
    return copy(ticket);
  }

  reply(ticketId: string, agentName: string, body: string): Ticket {
    return this.add(ticketId, agentName, body, false);
  }

  /** An internal note, for other agents only. */
  note(ticketId: string, agentName: string, body: string): Ticket {
    return this.add(ticketId, agentName, body, true);
  }

  close(ticketId: string): Ticket {
    const ticket = this.require(ticketId);
    ticket.status = 'closed';
    return copy(ticket);
  }

  /** The ticket as the help centre shows it to its customer. */
  customerView(ticketId: string): CustomerTicket {
    const ticket = this.require(ticketId);
    return {
      id: ticket.id,
      subject: ticket.subject,
      status: ticket.status,
      messages: ticket.messages
        .filter((message) => !message.internal)
        .map((message) => ({
          from: message.from === 'customer' ? 'you' : (message.agentName ?? 'support').split(' ')[0] ?? 'support',
          body: message.body,
          at: message.at,
        })),
    };
  }

  /** A customer's tickets, oldest first. */
  forUser(userId: string): Ticket[] {
    return [...this.tickets.values()].filter((ticket) => ticket.userId === userId).map(copy);
  }

  /** A customer's tickets as their own data, oldest first. */
  forSubject(userId: string): SubjectTicket[] {
    return this.forUser(userId).map((ticket) => ({
      id: ticket.id,
      subject: ticket.subject,
      status: ticket.status,
      openedAt: ticket.openedAt,
      messages: ticket.messages
        .filter((message) => !message.internal)
        .map((message) => ({
          from: message.from === 'customer' ? ('you' as const) : ('support' as const),
          body: message.body,
          at: message.at,
        })),
    }));
  }

  private add(ticketId: string, agentName: string, body: string, internal: boolean): Ticket {
    const ticket = this.require(ticketId);
    ticket.messages.push({ from: 'agent', agentName: text(agentName, 'an agent'), body: text(body, 'a message'), internal, at: this.now() });
    return copy(ticket);
  }

  private require(ticketId: string): Ticket {
    const ticket = this.tickets.get(ticketId);
    if (ticket === undefined) {
      throw new ServiceError('not_found', `no ticket ${ticketId}`);
    }
    return ticket;
  }

  private now(): string {
    return this.clock().toISOString();
  }
}
