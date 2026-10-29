import type { Clock } from '../clock.js';
import { DAY } from '../clock.js';
import { AuthzError } from '../errors.js';
import type { Binding } from '../model/bindings.js';
import { Sequence } from '../model/ids.js';
import type { AuthzService } from '../service.js';

export type RequestStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'withdrawn';

export interface AccessRequest {
  readonly id: string;
  readonly requester: string;
  readonly role: string;
  readonly scope: string;
  readonly reason: string;
  /** How long the access lasts once approved. */
  readonly durationMs: number;
  readonly createdAt: number;
  status: RequestStatus;
  decidedBy: string | null;
  bindingId: string | null;
}

/** How long a request waits for a decision before it lapses. */
export const REQUEST_TTL_MS = 7 * DAY;

/**
 * People ask for a role on a resource for a while; someone who may administer the resource approves (which
 * binds the role, expiring after the requested time) or rejects. Nobody decides their own request.
 */
export class AccessRequests {
  private readonly requests = new Map<string, AccessRequest>();
  private readonly ids = new Sequence('req');

  constructor(
    private readonly service: AuthzService,
    private readonly clock: Clock,
  ) {}

  open(input: { requester: string; role: string; scope: string; reason: string; durationMs: number }): AccessRequest {
    const policy = this.service.policy;
    policy.directory.user(input.requester);
    policy.roles.get(input.role);
    policy.resources.get(input.scope);
    if (!Number.isFinite(input.durationMs) || input.durationMs <= 0 || input.durationMs > 90 * DAY) {
      throw new AuthzError('invalid_request', 'access is requested for up to 90 days');
    }
    if (input.reason.trim().length < 10) {
      throw new AuthzError('invalid_request', 'say why the access is needed (at least 10 characters)');
    }
    const request: AccessRequest = { ...input, id: this.ids.next(), createdAt: this.clock.now(), status: 'pending', decidedBy: null, bindingId: null };
    this.requests.set(request.id, request);
    return request;
  }

  get(id: string): AccessRequest {
    const request = this.requests.get(id);
    if (request === undefined) {
      throw new AuthzError('not_found', `no request ${id}`);
    }
    this.lapse(request);
    return request;
  }

  private lapse(request: AccessRequest): void {
    if (request.status === 'pending' && this.clock.now() - request.createdAt > REQUEST_TTL_MS) {
      request.status = 'expired';
    }
  }

  private decidable(id: string, approver: string): AccessRequest {
    const request = this.get(id);
    if (request.status !== 'pending') {
      throw new AuthzError('invalid_request', `request ${id} is ${request.status}`);
    }
    if (approver === request.requester) {
      throw new AuthzError('forbidden', 'nobody decides their own request');
    }
    this.service.require(approver, 'admin', request.scope);
    return request;
  }

  approve(id: string, approver: string): Binding {
    const request = this.decidable(id, approver);
    const binding = this.service.policy.bind({
      role: request.role,
      subject: { kind: 'user', id: request.requester },
      scope: request.scope,
      expiresAt: this.clock.now() + request.durationMs,
    });
    request.status = 'approved';
    request.decidedBy = approver;
    request.bindingId = binding.id;
    return binding;
  }

  reject(id: string, approver: string): AccessRequest {
    const request = this.decidable(id, approver);
    request.status = 'rejected';
    request.decidedBy = approver;
    return request;
  }

  withdraw(id: string, requester: string): AccessRequest {
    const request = this.get(id);
    if (request.requester !== requester || request.status !== 'pending') {
      throw new AuthzError('invalid_request', `request ${id} cannot be withdrawn by ${requester}`);
    }
    request.status = 'withdrawn';
    return request;
  }

  /** Pending requests an approver may decide, oldest first. */
  inbox(approver: string): AccessRequest[] {
    return [...this.requests.values()]
      .filter((request) => {
        this.lapse(request);
        return request.status === 'pending' && request.requester !== approver && this.service.authorizer.check(approver, 'admin', request.scope).allowed;
      })
      .sort((a, b) => a.createdAt - b.createdAt);
  }
}
