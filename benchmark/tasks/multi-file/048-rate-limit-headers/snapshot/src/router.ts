import { GatewayError } from './errors.js';
import type { Method, Request, Response } from './http.js';

export interface HandlerContext {
  readonly request: Request;
  readonly params: Readonly<Record<string, string>>;
  readonly accountId: string;
}

export type Handler = (context: HandlerContext) => Response;

export interface RouteDefinition {
  readonly method: Method;
  /** `/projects/:id`: a segment starting with `:` captures that segment. */
  readonly pattern: string;
  readonly handler: Handler;
  /** What one request takes from the rate limit; 1 when not given. */
  readonly cost?: number;
  /** Whether a `200` to a `GET` may be served from the cache. */
  readonly cacheable?: boolean;
}

export interface Route extends RouteDefinition {
  readonly cost: number;
  readonly cacheable: boolean;
  readonly segments: readonly string[];
}

export interface Match {
  readonly route: Route;
  readonly params: Readonly<Record<string, string>>;
}

function segmentsOf(path: string): string[] {
  return path.split('/').filter((segment) => segment !== '');
}

export class Router {
  private readonly routes: Route[] = [];

  add(definition: RouteDefinition): Route {
    if (!definition.pattern.startsWith('/')) {
      throw new GatewayError('invalid_route', `a pattern starts with '/': '${definition.pattern}'`);
    }
    const cost = definition.cost ?? 1;
    if (!Number.isSafeInteger(cost) || cost < 1) {
      throw new GatewayError('invalid_route', `a route's cost is a whole number of at least 1, got ${String(cost)}`);
    }
    const segments = segmentsOf(definition.pattern);
    const shape = segments.map((segment) => (segment.startsWith(':') ? ':' : segment)).join('/');
    if (this.routes.some((route) => route.method === definition.method && route.segments.map((s) => (s.startsWith(':') ? ':' : s)).join('/') === shape)) {
      throw new GatewayError('duplicate_route', `${definition.method} ${definition.pattern} is already routed`);
    }
    const route = { ...definition, cost, cacheable: definition.cacheable ?? false, segments };
    this.routes.push(route);
    return route;
  }

  /** The route for a method and path, with its captured parameters; a literal segment wins over a capture. */
  match(method: Method, path: string): Match | null {
    const segments = segmentsOf(path.split('?')[0] ?? '');
    let best: Match | null = null;
    let bestLiterals = -1;
    for (const route of this.routes) {
      if (route.method !== method || route.segments.length !== segments.length) {
        continue;
      }
      const params: Record<string, string> = {};
      let literals = 0;
      const fits = route.segments.every((pattern, index) => {
        const actual = segments[index] ?? '';
        if (pattern.startsWith(':')) {
          params[pattern.slice(1)] = decodeURIComponent(actual);
          return true;
        }
        literals += 1;
        return pattern === actual;
      });
      if (fits && literals > bestLiterals) {
        best = { route, params };
        bestLiterals = literals;
      }
    }
    return best;
  }

  list(): Route[] {
    return [...this.routes];
  }
}
