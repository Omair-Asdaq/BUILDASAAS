import type { AuditLog } from './audit.js';
import { DAY, type Clock } from './clock.js';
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

/** A secret replaced by a rotation, still valid until `expiresAt`. */
interface PreviousSecret {
  readonly secret: string;
  readonly expiresAt: number;
}

export const DEFAULT_OVERLAP_MS = DAY;
export const MAX_OVERLAP_MS = 7 * DAY;

const URL_PATTERN = /^https:\/\/[a-z0-9.-]+(:\d+)?(\/\S*)?$/i;
const EVENT_TYPE = /^(\*|[a-z]+(\.[a-z_]+)+)$/;

export class EndpointRegistry {
  private readonly endpoints = new Map<string, Endpoint>();
  private readonly previous = new Map<string, PreviousSecret>();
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

  /** A new secret; the one it replaces stays valid for `overlapMs` more (0: not at all). */
  rotateSecret(id: string, overlapMs = DEFAULT_OVERLAP_MS): Endpoint {
    const endpoint = this.get(id);
    if (!Number.isSafeInteger(overlapMs) || overlapMs < 0 || overlapMs > MAX_OVERLAP_MS) {
      throw new WebhookError('invalid_overlap', `an overlap is a whole number of milliseconds up to 7 days, got ${String(overlapMs)}`);
    }
    const now = this.clock.now();
    if (this.previousAt(id, now) !== null) {
      throw new WebhookError('rotation_in_progress', `endpoint ${id} is still in the overlap of its last rotation`);
    }
    const rotated: Endpoint = { ...endpoint, secret: this.secrets.next() };
    this.endpoints.set(id, rotated);
    if (overlapMs > 0) {
      this.previous.set(id, { secret: endpoint.secret, expiresAt: now + overlapMs });
    } else {
      this.previous.delete(id);
    }
    this.audit.record({
      type: 'secret_rotated',
      endpointId: id,
      at: now,
      detail: overlapMs > 0 ? `previous secret valid until ${new Date(now + overlapMs).toISOString()}` : 'previous secret revoked',
    });
    return rotated;
  }

  /** Ends the overlap now: the previous secret stops being valid. */
  endSecretOverlap(id: string): Endpoint {
    const endpoint = this.get(id);
    const now = this.clock.now();
    if (this.previousAt(id, now) === null) {
      throw new WebhookError('no_rotation', `endpoint ${id} has no previous secret that is still valid`);
    }
    this.previous.delete(id);
    this.audit.record({ type: 'secret_overlap_ended', endpointId: id, at: now, detail: 'previous secret revoked' });
    return endpoint;
  }

  /** The secrets valid at `at`: the current one, then the previous one while it is valid. */
  signingSecrets(id: string, at: number): string[] {
    const endpoint = this.get(id);
    const previous = this.previousAt(id, at);
    return previous === null ? [endpoint.secret] : [endpoint.secret, previous.secret];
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

  private previousAt(id: string, at: number): PreviousSecret | null {
    const previous = this.previous.get(id);
    return previous !== undefined && at < previous.expiresAt ? previous : null;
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
