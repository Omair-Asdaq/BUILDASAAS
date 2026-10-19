import type { AuditLog } from './audit.js';
import { authenticate, authorize, requireSession } from './auth.js';
import type { Principal } from './auth.js';
import { ApiError } from './errors.js';
import { checkScopes, isRole } from './permissions.js';
import type { Permission } from './permissions.js';
import type { ProjectService } from './projects.js';
import type { SessionStore } from './sessions.js';
import type { TokenService } from './tokens.js';
import type { UserDirectory } from './users.js';

export type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export interface ApiRequest {
  method: Method;
  path: string;
  /** Header names in lower case. */
  headers: Record<string, string>;
  body?: unknown;
}

export interface ApiResponse {
  status: number;
  body: unknown;
}

export interface ApiDeps {
  users: UserDirectory;
  tokens: TokenService;
  sessions: SessionStore;
  projects: ProjectService;
  audit: AuditLog;
}

interface Route {
  method: Method;
  path: RegExp;
  /** What the route needs; `null` for managing tokens, which needs a session instead (SECURITY.md, rule 3). */
  permission: Permission | null;
  handle(principal: Principal, params: string[], body: Record<string, unknown>): ApiResponse;
}

const ok = (body: unknown, status = 200): ApiResponse => ({ status, body });

function text(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string') {
    throw new ApiError('invalid_input', `${field} is required`);
  }
  return value;
}

function bodyOf(request: ApiRequest): Record<string, unknown> {
  const body = request.body;
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

/** The API: every request authenticated, and every route authorized before it runs. */
export class Api {
  private readonly routes: Route[];

  constructor(private readonly deps: ApiDeps) {
    const { users, tokens, projects, audit } = deps;
    this.routes = [
      { method: 'GET', path: /^\/projects$/, permission: 'projects:read', handle: () => ok(projects.list()) },
      {
        method: 'GET',
        path: /^\/projects\/([^/]+)$/,
        permission: 'projects:read',
        handle: (_, [id]) => ok(projects.get(id ?? '')),
      },
      {
        method: 'POST',
        path: /^\/projects$/,
        permission: 'projects:write',
        handle: (principal, _, body) => ok(projects.create(principal.user.id, text(body, 'name')), 201),
      },
      {
        method: 'PATCH',
        path: /^\/projects\/([^/]+)$/,
        permission: 'projects:write',
        handle: (_, [id], body) => ok(projects.rename(id ?? '', text(body, 'name'))),
      },
      {
        method: 'DELETE',
        path: /^\/projects\/([^/]+)$/,
        permission: 'projects:admin',
        handle: (principal, [id]) => {
          const project = projects.archive(id ?? '');
          audit.record(principal.user.id, 'project.archived', project.id, project.name);
          return ok(project);
        },
      },
      { method: 'GET', path: /^\/members$/, permission: 'members:read', handle: () => ok(users.list()) },
      {
        method: 'PATCH',
        path: /^\/members\/([^/]+)$/,
        permission: 'members:admin',
        handle: (principal, [id], body) => {
          const role = body.role;
          if (!isRole(role)) {
            throw new ApiError('invalid_input', 'role is viewer, member or admin');
          }
          const user = users.setRole(id ?? '', role);
          audit.record(principal.user.id, 'member.role', user.id, role);
          return ok(user);
        },
      },
      {
        method: 'GET',
        path: /^\/billing$/,
        permission: 'billing:read',
        handle: () => ok({ plan: 'team', seats: users.list().filter((user) => !user.disabled).length }),
      },
      {
        method: 'POST',
        path: /^\/tokens$/,
        permission: null,
        handle: (principal, _, body) =>
          ok(tokens.create(principal.user.id, text(body, 'name'), checkScopes(body.scopes)), 201),
      },
      { method: 'GET', path: /^\/tokens$/, permission: null, handle: (principal) => ok(tokens.list(principal.user.id)) },
      {
        method: 'DELETE',
        path: /^\/tokens\/([^/]+)$/,
        permission: null,
        handle: (principal, [id]) => ok(tokens.revoke(principal.user.id, id ?? '')),
      },
    ];
  }

  handle(request: ApiRequest): ApiResponse {
    try {
      const principal = authenticate(request.headers, this.deps.tokens, this.deps.sessions);
      const matching = this.routes.filter((route) => route.path.test(request.path));
      const route = matching.find((entry) => entry.method === request.method);
      if (route === undefined) {
        return matching.length > 0
          ? { status: 405, body: { error: 'method_not_allowed', message: `${request.method} ${request.path}` } }
          : { status: 404, body: { error: 'not_found', message: `no route ${request.path}` } };
      }
      if (route.permission === null) {
        requireSession(principal);
      } else {
        authorize(principal, route.permission);
      }
      return route.handle(principal, (route.path.exec(request.path) ?? []).slice(1), bodyOf(request));
    } catch (error) {
      if (error instanceof ApiError) {
        return { status: error.status, body: { error: error.code, message: error.message } };
      }
      throw error;
    }
  }
}
