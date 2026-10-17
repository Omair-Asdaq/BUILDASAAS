import { AuditLog } from './audit.js';
import { systemClock, type Clock } from './clock.js';
import { DeliveryStore, type Delivery } from './deliveries.js';
import { Dispatcher } from './dispatcher.js';
import { EndpointRegistry, type Endpoint } from './endpoints.js';
import { WebhookError } from './errors.js';
import { randomSecrets, type SecretSource } from './secrets.js';
import type { Transport } from './transport.js';

export interface WebhookServiceOptions {
  readonly transport: Transport;
  readonly clock?: Clock;
  readonly secrets?: SecretSource;
}

const EVENT_TYPE = /^[a-z]+(\.[a-z_]+)+$/;

/** The entry point: endpoints, publishing, and the retry loop. */
export class WebhookService {
  readonly audit = new AuditLog();
  private readonly registry: EndpointRegistry;
  private readonly store = new DeliveryStore();
  private readonly dispatcher: Dispatcher;
  private readonly clock: Clock;
  private events = 0;

  constructor(options: WebhookServiceOptions) {
    this.clock = options.clock ?? systemClock;
    this.registry = new EndpointRegistry(options.secrets ?? randomSecrets, this.clock, this.audit);
    this.dispatcher = new Dispatcher(this.registry, this.store, options.transport, this.clock, this.audit);
  }

  register(url: string, eventTypes: readonly string[]): Endpoint {
    return this.registry.register(url, eventTypes);
  }

  endpoint(id: string): Endpoint {
    return this.registry.get(id);
  }

  endpoints(): Endpoint[] {
    return this.registry.all();
  }

  disable(id: string, reason: string): Endpoint {
    return this.registry.disable(id, reason);
  }

  enable(id: string): Endpoint {
    return this.registry.enable(id);
  }

  /** A new signing secret; the old one stays valid for `overlapMs` (default a day). */
  rotateSecret(endpointId: string, overlapMs?: number): Endpoint {
    return this.registry.rotateSecret(endpointId, overlapMs);
  }

  /** Revokes the previous secret now. */
  endSecretOverlap(endpointId: string): Endpoint {
    return this.registry.endSecretOverlap(endpointId);
  }

  /** The secrets deliveries are signed with now: the current one, then the previous one while it is valid. */
  signingSecrets(endpointId: string): string[] {
    return this.registry.signingSecrets(endpointId, this.clock.now());
  }

  /** Publishes an event to every enabled endpoint that receives its type; returns the deliveries it made. */
  publish(eventType: string, data: unknown): Delivery[] {
    if (!EVENT_TYPE.test(eventType)) {
      throw new WebhookError('invalid_event_type', `'${eventType}' is not an event type like 'invoice.paid'`);
    }
    this.events += 1;
    return this.dispatcher.publish(`evt_${String(this.events)}`, eventType, data);
  }

  /** Attempts every delivery whose retry is due. */
  runDue(): Delivery[] {
    return this.dispatcher.runDue();
  }

  deliveries(endpointId?: string): Delivery[] {
    return this.store.list(endpointId);
  }

  deliveryCounts(): Record<'pending' | 'delivered' | 'failed', number> {
    return this.store.counts();
  }
}
