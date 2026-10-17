import type { Clock } from '../clock.js';
import { messageOf } from '../errors.js';
import type { Policy, PolicyChange } from '../store/policy.js';

export interface Subscription {
  readonly id: string;
  readonly url: string;
  /** The kinds of change sent; all when empty. */
  readonly kinds: readonly PolicyChange['kind'][];
}

export interface Delivery {
  readonly subscription: string;
  readonly change: PolicyChange;
  attempts: number;
  nextAt: number;
  status: 'pending' | 'delivered' | 'failed';
  lastError: string | null;
}

export type Transport = (url: string, payload: PolicyChange) => void;

const BACKOFF_MS = [1_000, 5_000, 30_000, 120_000];

/** Sends policy changes to subscribers, retrying with backoff; a delivery that fails five times is given up. */
export class Webhooks {
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly queue: Delivery[] = [];
  private counter = 0;

  constructor(
    policy: Policy,
    private readonly clock: Clock,
    private readonly transport: Transport,
  ) {
    policy.onChange((change) => this.enqueue(change));
  }

  subscribe(url: string, kinds: readonly PolicyChange['kind'][] = []): Subscription {
    this.counter += 1;
    const subscription: Subscription = { id: `hook-${this.counter}`, url, kinds: [...kinds] };
    this.subscriptions.set(subscription.id, subscription);
    return subscription;
  }

  unsubscribe(id: string): boolean {
    return this.subscriptions.delete(id);
  }

  private enqueue(change: PolicyChange): void {
    for (const subscription of this.subscriptions.values()) {
      if (subscription.kinds.length === 0 || subscription.kinds.includes(change.kind)) {
        this.queue.push({ subscription: subscription.id, change, attempts: 0, nextAt: this.clock.now(), status: 'pending', lastError: null });
      }
    }
  }

  /** Delivers what is due; returns how many were delivered. */
  flush(): number {
    let delivered = 0;
    const now = this.clock.now();
    for (const delivery of this.queue) {
      if (delivery.status !== 'pending' || delivery.nextAt > now) {
        continue;
      }
      const subscription = this.subscriptions.get(delivery.subscription);
      if (subscription === undefined) {
        delivery.status = 'failed';
        delivery.lastError = 'unsubscribed';
        continue;
      }
      delivery.attempts += 1;
      try {
        this.transport(subscription.url, delivery.change);
        delivery.status = 'delivered';
        delivered += 1;
      } catch (error) {
        delivery.lastError = messageOf(error);
        const wait = BACKOFF_MS[delivery.attempts - 1];
        if (wait === undefined) {
          delivery.status = 'failed';
        } else {
          delivery.nextAt = now + wait;
        }
      }
    }
    return delivered;
  }

  pending(): Delivery[] {
    return this.queue.filter((delivery) => delivery.status === 'pending');
  }

  failed(): Delivery[] {
    return this.queue.filter((delivery) => delivery.status === 'failed');
  }
}
