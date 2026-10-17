import type { Clock } from '../clock.js';
import { messageOf } from '../errors.js';
import type { JsonValue } from '../json.js';
import type { HistoryEvent, HistoryEventType } from '../runtime/history.js';

export interface Subscription {
  readonly id: string;
  readonly url: string;
  /** The event types sent to this URL. */
  readonly events: readonly HistoryEventType[];
  /** Only events of instances of this workflow, when given. */
  readonly workflow?: string;
}

/** Whatever actually sends: injected, so tests and the engine never touch the network. */
export type Sender = (url: string, body: JsonValue) => Promise<void> | void;

export interface Delivery {
  readonly subscription: string;
  readonly event: number;
  readonly instanceId: string;
  attempts: number;
  nextAt: number;
  delivered: boolean;
  lastError: string | null;
}

/**
 * Sends history events to subscribed URLs. Each delivery is retried with doubling delays (1 s, 2 s, 4 s …) up
 * to `maxAttempts`, so a slow receiver neither blocks the engine nor loses events.
 */
export class Webhooks {
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly queue: Delivery[] = [];
  private readonly events = new Map<string, HistoryEvent>();

  constructor(
    private readonly sender: Sender,
    private readonly clock: Clock,
    private readonly maxAttempts = 5,
  ) {}

  subscribe(subscription: Subscription): void {
    this.subscriptions.set(subscription.id, subscription);
  }

  unsubscribe(id: string): boolean {
    return this.subscriptions.delete(id);
  }

  /** Queues a delivery of `event` to every subscription that wants it. */
  publish(event: HistoryEvent, workflow: string): number {
    let queued = 0;
    for (const subscription of this.subscriptions.values()) {
      if (!subscription.events.includes(event.type) || (subscription.workflow !== undefined && subscription.workflow !== workflow)) {
        continue;
      }
      this.events.set(`${event.instanceId}#${event.seq}`, event);
      this.queue.push({
        subscription: subscription.id,
        event: event.seq,
        instanceId: event.instanceId,
        attempts: 0,
        nextAt: this.clock.now(),
        delivered: false,
        lastError: null,
      });
      queued += 1;
    }
    return queued;
  }

  /** Sends every delivery that is due; returns how many succeeded. */
  async flush(): Promise<number> {
    let sent = 0;
    const now = this.clock.now();
    for (const delivery of this.queue) {
      if (delivery.delivered || delivery.attempts >= this.maxAttempts || delivery.nextAt > now) {
        continue;
      }
      const subscription = this.subscriptions.get(delivery.subscription);
      const event = this.events.get(`${delivery.instanceId}#${delivery.event}`);
      if (subscription === undefined || event === undefined) {
        continue;
      }
      delivery.attempts += 1;
      try {
        await this.sender(subscription.url, { instanceId: event.instanceId, seq: event.seq, type: event.type, at: event.at, detail: { ...event.detail } });
        delivery.delivered = true;
        sent += 1;
      } catch (error) {
        delivery.lastError = messageOf(error);
        delivery.nextAt = now + 1_000 * 2 ** (delivery.attempts - 1);
      }
    }
    return sent;
  }

  pending(): Delivery[] {
    return this.queue.filter((delivery) => !delivery.delivered && delivery.attempts < this.maxAttempts);
  }

  /** Deliveries that used every attempt without succeeding. */
  dead(): Delivery[] {
    return this.queue.filter((delivery) => !delivery.delivered && delivery.attempts >= this.maxAttempts);
  }
}
