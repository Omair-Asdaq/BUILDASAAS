import { header, withHeaders } from './headers.js';
import { empty, type Request, type Response } from './http.js';

export type Next = (request: Request) => Response;
export type Middleware = (request: Request, next: Next) => Response;

/** The middleware around a handler, the first outermost. */
export function compose(middleware: readonly Middleware[], handler: Next): Next {
  return middleware.reduceRight<Next>((next, current) => (request) => current(request, next), handler);
}

/** Gives every request and its response an `x-request-id`: the request's own, or the next of a counter. */
export function requestId(prefix = 'req'): Middleware {
  let count = 0;
  return (request, next) => {
    let id = header(request, 'x-request-id');
    if (id === undefined) {
      count += 1;
      id = `${prefix}-${String(count)}`;
    }
    const response = next({ ...request, headers: { ...request.headers, 'x-request-id': id } });
    return withHeaders(response, { 'x-request-id': id });
  };
}

/** Writes `GET /users/42 -> 200` for every request, once it is answered. */
export function logger(lines: string[]): Middleware {
  return (request, next) => {
    const response = next(request);
    lines.push(`${request.method} ${request.path} -> ${String(response.status)}`);
    return response;
  };
}

export interface CorsOptions {
  readonly origins: readonly string[];
  /** For preflights; GET, POST, PUT, PATCH and DELETE by default. */
  readonly methods?: readonly string[];
  readonly maxAgeSeconds?: number;
}

/**
 * Lets the listed origins call us: their responses carry `access-control-allow-origin`. A preflight (an OPTIONS
 * request with `access-control-request-method`) from one of them is answered here, with 204.
 */
export function cors(options: CorsOptions): Middleware {
  const methods = (options.methods ?? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).join(', ');
  return (request, next) => {
    const origin = header(request, 'origin');
    if (origin === undefined || !options.origins.includes(origin)) {
      return next(request);
    }
    const allowed = { 'access-control-allow-origin': origin, vary: 'origin' };
    if (request.method === 'OPTIONS' && header(request, 'access-control-request-method') !== undefined) {
      return empty(204, {
        ...allowed,
        'access-control-allow-methods': methods,
        'access-control-allow-headers': header(request, 'access-control-request-headers') ?? '',
        'access-control-max-age': String(options.maxAgeSeconds ?? 600),
      });
    }
    return withHeaders(next(request), allowed);
  };
}

/** A POST with `x-http-method-override: DELETE` is routed as a DELETE, for clients that only send GET and POST. */
export function methodOverride(): Middleware {
  return (request, next) => {
    const override = header(request, 'x-http-method-override')?.toUpperCase();
    if (request.method === 'POST' && override !== undefined && ['PUT', 'PATCH', 'DELETE'].includes(override)) {
      return next({ ...request, method: override });
    }
    return next(request);
  };
}
