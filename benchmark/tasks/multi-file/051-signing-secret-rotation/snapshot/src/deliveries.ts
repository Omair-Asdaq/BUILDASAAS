export interface Attempt {
  readonly at: number;
  /** The response's status; 0 when there was no response. */
  readonly status: number;
  /** The headers it was sent with. */
  readonly headers: Readonly<Record<string, string>>;
}

export type DeliveryStatus = 'pending' | 'delivered' | 'failed';

export interface Delivery {
  readonly id: string;
  readonly endpointId: string;
  readonly eventId: string;
  readonly eventType: string;
  /** The JSON body, the same on every attempt. */
  readonly body: string;
  status: DeliveryStatus;
  readonly attempts: Attempt[];
  /** When the next attempt is due; null once delivered or failed. */
  nextAttemptAt: number | null;
}

export class DeliveryStore {
  private readonly deliveries = new Map<string, Delivery>();
  private count = 0;

  create(endpointId: string, eventId: string, eventType: string, body: string, at: number): Delivery {
    this.count += 1;
    const delivery: Delivery = {
      id: `dlv_${String(this.count)}`,
      endpointId,
      eventId,
      eventType,
      body,
      status: 'pending',
      attempts: [],
      nextAttemptAt: at,
    };
    this.deliveries.set(delivery.id, delivery);
    return delivery;
  }

  get(id: string): Delivery | undefined {
    return this.deliveries.get(id);
  }

  /** The pending deliveries due at `now`, the longest-waiting first. */
  due(now: number): Delivery[] {
    return [...this.deliveries.values()]
      .filter((delivery) => delivery.status === 'pending' && delivery.nextAttemptAt !== null && delivery.nextAttemptAt <= now)
      .sort((a, b) => (a.nextAttemptAt ?? 0) - (b.nextAttemptAt ?? 0));
  }

  /** Every delivery in the order it was made; only one endpoint's when `endpointId` is given. */
  list(endpointId?: string): Delivery[] {
    return [...this.deliveries.values()].filter((delivery) => endpointId === undefined || delivery.endpointId === endpointId);
  }

  counts(): Record<DeliveryStatus, number> {
    const counts: Record<DeliveryStatus, number> = { pending: 0, delivered: 0, failed: 0 };
    for (const delivery of this.deliveries.values()) {
      counts[delivery.status] += 1;
    }
    return counts;
  }
}
