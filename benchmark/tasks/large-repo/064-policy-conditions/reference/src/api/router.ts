import { AuthzError } from '../errors.js';
import type { AuthzErrorCode } from '../errors.js';
import type { Subject } from '../model/principals.js';
import type { AuthzService } from '../service.js';

export interface ApiRequest {
  readonly method: 'GET' | 'POST' | 'DELETE';
  readonly path: string;
  /** The user making the request. */
  readonly caller: string;
  readonly body?: unknown;
}

export interface ApiResponse {
  readonly status: number;
  readonly body: unknown;
}

const STATUS: Readonly<Record<AuthzErrorCode, number>> = {
  not_found: 404,
  duplicate: 409,
  invalid_id: 400,
  invalid_permission: 400,
  invalid_role: 400,
  invalid_binding: 400,
  invalid_attributes: 400,
  invalid_request: 400,
  invalid_document: 400,
  invalid_condition: 400,
  cycle: 409,
  in_use: 409,
  forbidden: 403,
};

function body<T>(request: ApiRequest): T {
  if (request.body === null || typeof request.body !== 'object') {
    throw new AuthzError('invalid_request', 'the body must be an object');
  }
  return request.body as T;
}

/** Administering a resource's access needs the `admin` action on it (`<type>:admin`). */
function requireAdmin(service: AuthzService, caller: string, resource: string): void {
  service.require(caller, 'admin', resource);
}

type Route = {
  method: ApiRequest['method'];
  pattern: RegExp;
  run: (service: AuthzService, request: ApiRequest, params: string[]) => ApiResponse;
};

const ROUTES: readonly Route[] = [
  {
    method: 'POST',
    pattern: /^\/check$/,
    run: (service, request) => {
      const { principal, action, resource, context } = body<{ principal?: string; action: string; resource: string; context?: Record<string, never> }>(request);
      const who = principal ?? request.caller;
      // Asking about someone else is auditing their access.
      if (who !== request.caller) {
        service.require(request.caller, 'audit', resource);
      }
      return { status: 200, body: service.check(who, action, resource, context) };
    },
  },
  {
    method: 'GET',
    pattern: /^\/resources\/([^/]+)\/who-can\/([^/]+)$/,
    run: (service, request, [resource = '', action = '']) => {
      requireAdmin(service, request.caller, resource);
      return { status: 200, body: service.whoCan(action, resource) };
    },
  },
  {
    method: 'GET',
    pattern: /^\/resources\/([^/]+)\/explain\/([^/]+)\/([^/]+)$/,
    run: (service, request, [resource = '', principal = '', action = '']) => {
      requireAdmin(service, request.caller, resource);
      return { status: 200, body: service.explain(principal, action, resource) };
    },
  },
  {
    method: 'POST',
    pattern: /^\/bindings$/,
    run: (service, request) => {
      const input = body<{ role: string; subject: Subject; scope: string; expiresAt?: number | null }>(request);
      requireAdmin(service, request.caller, input.scope);
      return { status: 201, body: service.policy.bind(input) };
    },
  },
  {
    method: 'DELETE',
    pattern: /^\/bindings\/([^/]+)$/,
    run: (service, request, [id = '']) => {
      requireAdmin(service, request.caller, service.policy.binding(id).scope);
      service.policy.unbind(id);
      return { status: 204, body: null };
    },
  },
  {
    method: 'POST',
    pattern: /^\/resources$/,
    run: (service, request) => {
      const input = body<{ id: string; type: string; parent: string; attributes?: Record<string, never> }>(request);
      service.require(request.caller, 'create', input.parent);
      return { status: 201, body: service.policy.addResource({ ...input, owner: request.caller }) };
    },
  },
  {
    method: 'GET',
    pattern: /^\/me\/accessible\/([^/]+)$/,
    run: (service, request, [action = '']) => ({ status: 200, body: service.accessible(request.caller, action) }),
  },
];

/** Routes a request: 404 for no route, the refusal's status for an `AuthzError`, 500 for anything else. */
export function handle(service: AuthzService, request: ApiRequest): ApiResponse {
  const path = request.path.replace(/\/+$/, '') || '/';
  for (const route of ROUTES) {
    if (route.method !== request.method) {
      continue;
    }
    const match = route.pattern.exec(path);
    if (match === null) {
      continue;
    }
    try {
      return route.run(service, request, match.slice(1).map(decodeURIComponent));
    } catch (error) {
      if (error instanceof AuthzError) {
        return { status: STATUS[error.code] ?? 400, body: { error: { code: error.code, message: error.message } } };
      }
      return { status: 500, body: { error: { code: 'internal', message: 'the request failed' } } };
    }
  }
  return { status: 404, body: { error: { code: 'no_route', message: `no route for ${request.method} ${path}` } } };
}
