import type { AuditLog } from './audit.js';
import type { Clock } from './clock.js';
import { WebhookError } from './errors.js';
import type { SecretSource } from './secrets.js';

export interface Endpoint {
  readonly id: string;
  readonly url: string;
  /** The event types it receives; `*` receives every type. */
  readonly eventTypes: readonly string[];
  /** The secret its deliveries are signed with. */
  readonly secret: string;
  readonly enabled: boolean;
  readonly createdAt: number;
}

const URL_PATTERN = /^https:\/\/[a-z0-9.-]+(:\d+)?(\/\S*)?$/i;
const EVENT_TYPE = /^(\*|[a-z]+(\.[a-z_]+)+)$/;

export class EndpointRegistry {
  private readonly endpoints = new Map<string, Endpoint>();
  private count = 0;
  private readonly secrets: SecretSource;
  private readonly clock: Clock;
  private readonly audit: AuditLog;

  constructor(secrets: SecretSource, clock: Clock, audit: AuditLog) {
    this.secrets = secrets;
    this.clock = clock;
    this.audit = audit;
  }

  register(url: string, eventTypes: readonly string[]): Endpoint {
    if (!URL_PATTERN.test(url)) {
      throw new WebhookError('invalid_url', `an endpoint is an https URL, got '${url}'`);
    }
    if (eventTypes.length === 0) {
      throw new WebhookError('invalid_event_type', 'an endpoint receives at least one event type');
    }
    for (const type of eventTypes) {
      if (!EVENT_TYPE.test(type)) {
        throw new WebhookError('invalid_event_type', `'${type}' is not an event type like 'invoice.paid', nor '*'`);
      }
    }
    this.count += 1;
    const endpoint: Endpoint = {
      id: `ep_${String(this.count)}`,
      url,
      eventTypes: [...new Set(eventTypes)],
      secret: this.secrets.next(),
      enabled: true,
      createdAt: this.clock.now(),
    };
    this.endpoints.set(endpoint.id, endpoint);
    this.audit.record({ type: 'endpoint_registered', endpointId: endpoint.id, at: endpoint.createdAt, detail: url });
    return endpoint;
  }

  get(id: string): Endpoint {
    const endpoint = this.endpoints.get(id);
    if (endpoint === undefined) {
      throw new WebhookError('unknown_endpoint', `there is no endpoint '${id}'`);
    }
    return endpoint;
  }

  disable(id: string, reason: string): Endpoint {
    return this.setEnabled(id, false, reason);
  }

  enable(id: string): Endpoint {
    return this.setEnabled(id, true, '');
  }

  /** The enabled endpoints that receive `eventType`, in the order they were registered. */
  receiving(eventType: string): Endpoint[] {
    return this.all().filter(
      (endpoint) => endpoint.enabled && (endpoint.eventTypes.includes('*') || endpoint.eventTypes.includes(eventType)),
    );
  }

  all(): Endpoint[] {
    return [...this.endpoints.values()];
  }

  private setEnabled(id: string, enabled: boolean, detail: string): Endpoint {
    const endpoint = { ...this.get(id), enabled };
    this.endpoints.set(id, endpoint);
    this.audit.record({
      type: enabled ? 'endpoint_enabled' : 'endpoint_disabled',
      endpointId: id,
      at: this.clock.now(),
      detail,
    });
    return endpoint;
  }
}
