import type { Booking } from './bookings.js';
import { describeRule } from './recurrence.js';
import type { Resource } from './resources.js';
import { clockTime, formatTime } from './time.js';

export type NoticeKind = 'booked' | 'cancelled' | 'occurrence_cancelled' | 'occurrence_moved';

export interface Notice {
  /** The booking's owner. */
  readonly to: string;
  readonly kind: NoticeKind;
  readonly text: string;
}

/** Notices waiting to be sent, oldest first. */
export class Outbox {
  private readonly notices: Notice[] = [];

  send(notice: Notice): void {
    this.notices.push(notice);
  }

  /** Every notice; only one person's when `to` is given. */
  list(to?: string): Notice[] {
    return this.notices.filter((notice) => to === undefined || notice.to === to);
  }
}

/** `Standup in Room A, 2026-03-16T09:00-09:30, weekly on Mon, Wed, 6 times`. */
export function describeBooking(booking: Booking, resource: Resource): string {
  const when = `${formatTime(booking.start)}-${clockTime(booking.start + booking.durationMs)}`;
  const text = `${booking.title} in ${resource.name}, ${when}`;
  return booking.rule === undefined ? text : `${text}, ${describeRule(booking.rule)}`;
}
