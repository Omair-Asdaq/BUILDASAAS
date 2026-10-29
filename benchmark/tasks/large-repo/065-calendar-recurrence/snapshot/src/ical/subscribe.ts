import type { Clock } from '../clock.js';
import { CalendarError } from '../errors.js';
import { Calendar } from '../model/calendar.js';
import { importCalendar } from './import.js';

/** Fetches a feed's text; the network lives outside chronos. */
export type Fetcher = (url: string) => string;

export interface Subscription {
  readonly url: string;
  readonly calendar: Calendar;
  readonly refreshMinutes: number;
  lastRefresh: number | null;
  lastError: string | null;
}

/**
 * Calendars kept in step with iCalendar feeds (a team's holidays, a sports fixture list). A refresh replaces
 * the calendar's events with the feed's; a feed that fails to load or parse leaves the last good copy.
 */
export class Subscriptions {
  private readonly subscriptions = new Map<string, Subscription>();

  constructor(
    private readonly clock: Clock,
    private readonly fetch: Fetcher,
  ) {}

  subscribe(url: string, name: string, zone: string, refreshMinutes = 60): Subscription {
    if (this.subscriptions.has(url)) {
      throw new CalendarError('duplicate', `already subscribed to ${url}`);
    }
    const subscription: Subscription = { url, calendar: new Calendar(`feed-${this.subscriptions.size + 1}`, name, zone, this.clock), refreshMinutes, lastRefresh: null, lastError: null };
    this.subscriptions.set(url, subscription);
    this.refresh(url);
    return subscription;
  }

  refresh(url: string): boolean {
    const subscription = this.subscriptions.get(url);
    if (subscription === undefined) {
      throw new CalendarError('not_found', `not subscribed to ${url}`);
    }
    try {
      const fresh = importCalendar(this.fetch(url), this.clock, { id: subscription.calendar.id, zone: subscription.calendar.defaultZone });
      for (const event of subscription.calendar.events()) {
        subscription.calendar.remove(event.id);
      }
      for (const event of fresh.events()) {
        subscription.calendar.add({ ...event, id: event.id, recurrence: event.recurrence, attendees: event.attendees.map((attendee) => ({ email: attendee.email, optional: attendee.optional })) });
      }
      subscription.lastRefresh = this.clock.now();
      subscription.lastError = null;
      return true;
    } catch (error) {
      subscription.lastError = error instanceof Error ? error.message : String(error);
      return false;
    }
  }

  /** Refreshes every feed whose refresh is due; returns how many were refreshed. */
  refreshDue(): number {
    let count = 0;
    for (const subscription of this.subscriptions.values()) {
      const due = subscription.lastRefresh === null || this.clock.now() - subscription.lastRefresh >= subscription.refreshMinutes * 60_000;
      if (due && this.refresh(subscription.url)) {
        count += 1;
      }
    }
    return count;
  }

  list(): Subscription[] {
    return [...this.subscriptions.values()];
  }
}
