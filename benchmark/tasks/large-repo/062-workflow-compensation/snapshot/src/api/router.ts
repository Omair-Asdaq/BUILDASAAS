import { HandlerError, WorkflowError } from '../errors.js';
import type { WorkflowErrorCode } from '../errors.js';
import { isJson } from '../json.js';
import type { JsonValue } from '../json.js';
import { findInstances } from '../query/queries.js';
import type { InstanceStatus } from '../runtime/instance.js';
import type { WorkflowService } from '../service.js';
import { can } from './permissions.js';
import type { Role } from './permissions.js';

export interface ApiRequest {
  readonly method: 'GET' | 'POST' | 'DELETE';
  readonly path: string;
  readonly role: Role;
  readonly body?: JsonValue;
  readonly query?: Readonly<Record<string, string>>;
}

export interface ApiResponse {
  readonly status: number;
  readonly body: JsonValue;
}

/** How each refusal maps to an HTTP status. */
const STATUS_OF: Readonly<Record<WorkflowErrorCode, number>> = {
  invalid_definition: 400,
  duplicate_definition: 409,
  unknown_definition: 404,
  unknown_handler: 400,
  duplicate_handler: 409,
  unknown_instance: 404,
  duplicate_instance: 409,
  not_cancellable: 409,
  not_waiting: 409,
  invalid_signal: 400,
  invalid_input: 400,
  step_timeout: 500,
  not_admitted: 429,
  invalid_record: 500,
};

function ok(body: JsonValue, status = 200): ApiResponse {
  return { status, body };
}

function problem(status: number, code: string, message: string): ApiResponse {
  return { status, body: { error: { code, message } } };
}

/** An instance as the API shows it: no internal bookkeeping. */
export function present(instance: ReturnType<WorkflowService['instance']>): JsonValue {
  return {
    id: instance.id,
    workflow: instance.definition.name,
    version: instance.definition.version,
    status: instance.status,
    step: instance.steps[instance.cursor]?.name ?? null,
    output: instance.output,
    error: instance.error,
    failedStep: instance.failedStep,
  };
}

type Route = { method: ApiRequest['method']; pattern: RegExp; action: string; run: (service: WorkflowService, request: ApiRequest, params: string[]) => Promise<ApiResponse> | ApiResponse };

const ROUTES: readonly Route[] = [
  {
    method: 'POST',
    pattern: /^\/workflows\/([^/]+)\/instances$/,
    action: 'start',
    run: (service, request, [name]) => {
      const body = (request.body ?? {}) as { input?: JsonValue; idempotencyKey?: unknown };
      const options = typeof body.idempotencyKey === 'string' ? { idempotencyKey: body.idempotencyKey } : {};
      return ok(present(service.start(name ?? '', body.input ?? null, options)), 201);
    },
  },
  {
    method: 'GET',
    pattern: /^\/instances\/([^/]+)$/,
    action: 'read',
    run: (service, _request, [id]) => ok(present(service.instance(id ?? ''))),
  },
  {
    method: 'GET',
    pattern: /^\/instances\/([^/]+)\/history$/,
    action: 'read',
    run: (service, _request, [id]) =>
      ok(service.history(id ?? '').map((event) => ({ seq: event.seq, type: event.type, at: event.at, detail: { ...event.detail } }))),
  },
  {
    method: 'GET',
    pattern: /^\/instances$/,
    action: 'read',
    run: (service, request) => {
      const status = request.query?.status as InstanceStatus | undefined;
      const workflow = request.query?.workflow;
      const found = findInstances(service.store, {
        ...(status === undefined ? {} : { status }),
        ...(workflow === undefined ? {} : { workflow }),
      });
      return ok(found.map(present));
    },
  },
  {
    method: 'POST',
    pattern: /^\/instances\/([^/]+)\/signals\/([^/]+)$/,
    action: 'signal',
    run: (service, request, [id, name]) => ok(present(service.signal(id ?? '', name ?? '', request.body ?? null))),
  },
  {
    method: 'POST',
    pattern: /^\/instances\/([^/]+)\/cancel$/,
    action: 'cancel',
    run: (service, _request, [id]) => ok(present(service.cancel(id ?? ''))),
  },
  {
    method: 'POST',
    pattern: /^\/run$/,
    action: 'operate',
    run: async (service) => ok({ units: await service.run() }),
  },
];

/** Routes a request to the service: 404 for no route, 403 for a role that may not, the error's status otherwise. */
export async function handle(service: WorkflowService, request: ApiRequest): Promise<ApiResponse> {
  const path = request.path.replace(/\/+$/, '') || '/';
  for (const route of ROUTES) {
    if (route.method !== request.method) {
      continue;
    }
    const match = route.pattern.exec(path);
    if (match === null) {
      continue;
    }
    if (!can(request.role, route.action)) {
      return problem(403, 'forbidden', `${request.role} may not ${route.action}`);
    }
    if (request.body !== undefined && !isJson(request.body)) {
      return problem(400, 'invalid_body', 'the body must be JSON');
    }
    try {
      return await route.run(service, request, match.slice(1).map(decodeURIComponent));
    } catch (error) {
      if (error instanceof WorkflowError) {
        return problem(STATUS_OF[error.code], error.code, error.message);
      }
      if (error instanceof HandlerError) {
        return problem(502, error.code, error.message);
      }
      return problem(500, 'internal', 'the request failed');
    }
  }
  return problem(404, 'not_found', `no route for ${request.method} ${path}`);
}
