import type { AuditLog } from './audit.js';
import type { Clock } from './clock.js';
import type { Delivery, DeliveryStore } from './deliveries.js';
import type { EndpointRegistry } from './endpoints.js';
import { isRetryable, isSuccess, retryAt } from './retry.js';
import { SIGNATURE_HEADER, signatureHeader } from './signature.js';
import type { Transport } from './transport.js';

/** Makes deliveries and attempts them: at once when published, and again when a retry is due. */
export class Dispatcher {
  private readonly registry: EndpointRegistry;
  private readonly store: DeliveryStore;
  private readonly transport: Transport;
  private readonly clock: Clock;
  private readonly audit: AuditLog;

  constructor(registry: EndpointRegistry, store: DeliveryStore, transport: Transport, clock: Clock, audit: AuditLog) {
    this.registry = registry;
    this.store = store;
    this.transport = transport;
    this.clock = clock;
    this.audit = audit;
  }

  /** One delivery per enabled endpoint that receives the type, each attempted at once. */
  publish(eventId: string, eventType: string, data: unknown): Delivery[] {
    const now = this.clock.now();
    const body = JSON.stringify({ id: eventId, type: eventType, created: Math.floor(now / 1000), data });
    const deliveries = this.registry
      .receiving(eventType)
      .map((endpoint) => this.store.create(endpoint.id, eventId, eventType, body, now));
    for (const delivery of deliveries) {
      this.attempt(delivery);
    }
    return deliveries;
  }

  /** Attempts every delivery that is due. */
  runDue(): Delivery[] {
    const due = this.store.due(this.clock.now());
    for (const delivery of due) {
      this.attempt(delivery);
    }
    return due;
  }

  private attempt(delivery: Delivery): void {
    const endpoint = this.registry.get(delivery.endpointId);
    const now = this.clock.now();
    if (!endpoint.enabled) {
      this.fail(delivery, now, 'endpoint disabled');
      return;
    }
    const timestamp = Math.floor(now / 1000);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Webhook-Id': delivery.id,
      'Webhook-Timestamp': String(timestamp),
      // Every secret valid at this attempt, so a receiver mid-rotation accepts it with either.
      [SIGNATURE_HEADER]: signatureHeader(this.registry.signingSecrets(endpoint.id, now), timestamp, delivery.body),
    };
    let status: number;
    try {
      status = this.transport.send({ url: endpoint.url, headers, body: delivery.body });
    } catch {
      status = 0;
    }
    delivery.attempts.push({ at: now, status, headers });
    if (isSuccess(status)) {
      delivery.status = 'delivered';
      delivery.nextAttemptAt = null;
      return;
    }
    const next = isRetryable(status) ? retryAt(delivery.attempts.length, now) : null;
    if (next === null) {
      this.fail(delivery, now, `last status ${String(status)}`);
      return;
    }
    delivery.nextAttemptAt = next;
  }

  private fail(delivery: Delivery, at: number, why: string): void {
    delivery.status = 'failed';
    delivery.nextAttemptAt = null;
    this.audit.record({
      type: 'delivery_failed',
      endpointId: delivery.endpointId,
      at,
      detail: `${delivery.id} after ${String(delivery.attempts.length)} attempts, ${why}`,
    });
  }
}
