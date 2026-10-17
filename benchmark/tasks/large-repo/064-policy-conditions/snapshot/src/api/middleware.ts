import { AuthzError } from '../errors.js';
import type { AuthzService } from '../service.js';

/** How an HTTP route maps to a check: the action, and where in the path the resource id is. */
export interface RouteRule {
  readonly method: string;
  /** A path pattern with `:name` segments: `/documents/:id`. */
  readonly path: string;
  readonly action: string;
  /** The segment holding the resource id. */
  readonly resourceParam: string;
}

export interface HttpRequest {
  readonly method: string;
  readonly path: string;
  readonly user: string | null;
}

export type Guard = (request: HttpRequest) => { status: 200 } | { status: 401 | 403 | 404; reason: string };

function matcher(pattern: string): (path: string) => Record<string, string> | null {
  const names: string[] = [];
  const source = pattern.replace(/:([A-Za-z_]+)/g, (_, name: string) => {
    names.push(name);
    return '([^/]+)';
  });
  const regex = new RegExp(`^${source}/?$`);
  return (path) => {
    const match = regex.exec(path);
    return match === null ? null : Object.fromEntries(names.map((name, index) => [name, decodeURIComponent(match[index + 1] ?? '')]));
  };
}

/**
 * A guard for an HTTP server: the first rule matching the request's method and path names the check; no
 * user is 401, a refusal 403, an unknown resource 404. A request no rule matches is let through (other
 * layers route it).
 */
export function guard(service: AuthzService, rules: readonly RouteRule[]): Guard {
  const compiled = rules.map((rule) => ({ rule, match: matcher(rule.path) }));
  return (request) => {
    for (const { rule, match } of compiled) {
      if (rule.method !== request.method) {
        continue;
      }
      const params = match(request.path);
      if (params === null) {
        continue;
      }
      if (request.user === null) {
        return { status: 401, reason: 'sign in first' };
      }
      const resource = params[rule.resourceParam];
      if (resource === undefined) {
        throw new AuthzError('invalid_request', `rule ${rule.path} has no :${rule.resourceParam}`);
      }
      const decision = service.check(request.user, rule.action, resource);
      if (decision.allowed) {
        return { status: 200 };
      }
      return { status: decision.reason === 'unknown_resource' ? 404 : 403, reason: decision.reason };
    }
    return { status: 200 };
  };
}
