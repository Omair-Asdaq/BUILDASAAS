import { HttpError, RouterError } from './errors.js';
import { STATUS_TEXT, finalize, json, type Request, type Response } from './http.js';
import { compose, type Middleware } from './middleware.js';
import { compilePattern } from './path.js';
import { RouteTable, type Handler, type Route } from './routes.js';

export interface RouterOptions {
  /** Told of an error a handler threw that is not an HttpError; the client gets a bare 500. */
  readonly onError?: (error: unknown, request: Request) => void;
}

interface Mount {
  readonly prefix: string;
  readonly router: Router;
}

/** Routes, middleware and mounted routers. */
export class Router {
  private readonly table = new RouteTable();
  private readonly middleware: Middleware[] = [];
  private readonly mounts: Mount[] = [];
  private readonly onError: ((error: unknown, request: Request) => void) | undefined;

  constructor(options: RouterOptions = {}) {
    this.onError = options.onError;
  }

  get(pattern: string, handler: Handler, name?: string): this {
    return this.route('GET', pattern, handler, name);
  }

  post(pattern: string, handler: Handler, name?: string): this {
    return this.route('POST', pattern, handler, name);
  }

  put(pattern: string, handler: Handler, name?: string): this {
    return this.route('PUT', pattern, handler, name);
  }

  patch(pattern: string, handler: Handler, name?: string): this {
    return this.route('PATCH', pattern, handler, name);
  }

  delete(pattern: string, handler: Handler, name?: string): this {
    return this.route('DELETE', pattern, handler, name);
  }

  /** A route for every method. */
  all(pattern: string, handler: Handler, name?: string): this {
    return this.route('*', pattern, handler, name);
  }

  route(method: string, pattern: string, handler: Handler, name?: string): this {
    this.table.add(method, pattern, handler, name);
    return this;
  }

  use(middleware: Middleware): this {
    this.middleware.push(middleware);
    return this;
  }

  /** Hands every request under `prefix` to another router, which sees the path without the prefix. */
  mount(prefix: string, router: Router): this {
    const pattern = compilePattern(prefix);
    if (prefix === '/' || pattern.names.length > 0) {
      throw new RouterError('invalid_route', `a mount needs a fixed prefix like /api, not ${prefix}`);
    }
    if (this.mounts.some((mount) => mount.prefix === prefix)) {
      throw new RouterError('duplicate_route', `${prefix} is mounted already`);
    }
    this.mounts.push({ prefix, router });
    return this;
  }

  routes(): Route[] {
    return this.table.all();
  }

  urlFor(
    name: string,
    params: Readonly<Record<string, string | number>> = {},
    query: Readonly<Record<string, string | number | readonly (string | number)[]>> = {},
  ): string {
    return this.table.urlFor(name, params, query);
  }

  /** Answers a request: middleware around routing, then `content-length` set. */
  handle(request: Request): Response {
    return finalize(this.respond(request));
  }

  /** This router's middleware around its routing. */
  private respond(request: Request): Response {
    return compose(this.middleware, (inner) => this.dispatch(inner))(request);
  }

  /** Routing, with what a handler throws turned into a response. */
  private dispatch(request: Request): Response {
    try {
      return this.answer(request);
    } catch (error) {
      if (error instanceof HttpError) {
        return json(error.status, { error: error.expose ? error.message : (STATUS_TEXT[error.status] ?? 'error') });
      }
      this.onError?.(error, request);
      return json(500, { error: 'internal_error' });
    }
  }

  /** Mounts first, then this router's routes in the order added; 404 when nothing matches. */
  private answer(request: Request): Response {
    const mount = this.mountFor(request.path);
    if (mount !== undefined) {
      return mount.router.respond({ ...request, path: request.path.slice(mount.prefix.length) || '/' });
    }
    const match = this.table.find(request.method, request.path);
    if (match === null) {
      return json(404, { error: 'not_found', path: request.path });
    }
    return match.route.handler({ ...request, params: match.params });
  }

  private mountFor(path: string): Mount | undefined {
    return this.mounts.find((mount) => path === mount.prefix || path.startsWith(`${mount.prefix}/`));
  }
}
