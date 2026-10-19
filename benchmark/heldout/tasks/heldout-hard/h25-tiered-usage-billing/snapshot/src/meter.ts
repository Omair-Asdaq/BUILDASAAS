import { BillingError } from './errors.js';

/** One delivery of usage from a product: so much of a metric, at a moment, under a key the sender chose. */
export interface UsageEvent {
  customerId: string;
  metric: string;
  quantity: number;
  /** ISO 8601 UTC. */
  at: string;
  /** Identifies the event: a retried delivery carries the same key. */
  key: string;
}

const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

/** The usage every customer reported. Each event is counted once (README, rule 2). */
export class UsageMeter {
  private readonly events: UsageEvent[] = [];
  private readonly keys = new Set<string>();

  /** Records an event: `false` for a key already recorded, which is acknowledged and not counted again. */
  record(event: UsageEvent): boolean {
    if (event.customerId.trim() === '' || event.metric.trim() === '' || event.key.trim() === '') {
      throw new BillingError('invalid_input', 'a usage event names a customer, a metric and a key');
    }
    if (!Number.isSafeInteger(event.quantity) || event.quantity < 1) {
      throw new BillingError('invalid_input', `a quantity is a whole number of at least 1 (${event.key})`);
    }
    if (!MOMENT.test(event.at) || Number.isNaN(Date.parse(event.at))) {
      throw new BillingError('invalid_input', `not a moment: ${event.at}`);
    }
    if (this.keys.has(event.key)) {
      return false;
    }
    this.keys.add(event.key);
    this.events.push({ ...event });
    return true;
  }

  /** How much of `metric` a customer used in [from, to): ISO dates or moments, compared as written. */
  total(customerId: string, metric: string, from: string, to: string): number {
    return this.events
      .filter((event) => event.customerId === customerId && event.metric === metric)
      .filter((event) => event.at >= from && event.at < to)
      .reduce((total, event) => total + event.quantity, 0);
  }

  /** A customer's events, oldest first. */
  history(customerId: string): UsageEvent[] {
    return this.events
      .filter((event) => event.customerId === customerId)
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
      .map((event) => ({ ...event }));
  }
}
