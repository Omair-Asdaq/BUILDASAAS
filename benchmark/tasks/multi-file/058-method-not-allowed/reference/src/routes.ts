import { RouterError } from './errors.js';
import { METHODS, type Request, type Response } from './http.js';
import { buildPath, compilePattern, matchPattern, type Pattern } from './path.js';
import { formatQuery } from './query.js';

export type Handler = (request: Request) => Response;

export interface Route {
  /** One of METHODS, or `*` for every method. */
  readonly method: string;
  readonly pattern: Pattern;
  readonly handler: Handler;
  readonly name: string | undefined;
}

export interface Match {
  readonly route: Route;
  readonly params: Record<string, string>;
}

/** Routes in the order added. */
export class RouteTable {
  private readonly routes: Route[] = [];
  private readonly named = new Map<string, Route>();

  add(method: string, source: string, handler: Handler, name?: string): Route {
    const upper = method.toUpperCase();
    if (upper !== '*' && !(METHODS as readonly string[]).includes(upper)) {
      throw new RouterError('invalid_route', `${method} is not a method we route`);
    }
    const pattern = compilePattern(source);
    if (this.routes.some((route) => route.method === upper && route.pattern.source === source)) {
      throw new RouterError('duplicate_route', `${upper} ${source} is routed already`);
    }
    if (name !== undefined && this.named.has(name)) {
      throw new RouterError('duplicate_route', `a route is named ${name} already`);
    }
    const route: Route = { method: upper, pattern, handler, name };
    this.routes.push(route);
    if (name !== undefined) {
      this.named.set(name, route);
    }
    return route;
  }

  /** The first route, in the order added, for the method (or for every method) whose pattern matches the path. */
  find(method: string, path: string): Match | null {
    for (const route of this.routes) {
      if (route.method !== method && route.method !== '*') {
        continue;
      }
      const params = matchPattern(route.pattern, path);
      if (params !== null) {
        return { route, params };
      }
    }
    return null;
  }

  /**
   * The methods of every route whose pattern matches the path, with HEAD for GET and OPTIONS when there is any,
   * in the order of METHODS; none when no route matches.
   */
  methodsFor(path: string): string[] {
    const methods = new Set<string>();
    for (const route of this.routes) {
      if (matchPattern(route.pattern, path) === null) {
        continue;
      }
      if (route.method === '*') {
        METHODS.forEach((method) => methods.add(method));
      } else {
        methods.add(route.method);
      }
    }
    if (methods.size === 0) {
      return [];
    }
    if (methods.has('GET')) {
      methods.add('HEAD');
    }
    methods.add('OPTIONS');
    return METHODS.filter((method) => methods.has(method));
  }

  all(): Route[] {
    return [...this.routes];
  }

  /** The URL of a named route: `/users/42?tab=posts`. */
  urlFor(
    name: string,
    params: Readonly<Record<string, string | number>> = {},
    query: Readonly<Record<string, string | number | readonly (string | number)[]>> = {},
  ): string {
    const route = this.named.get(name);
    if (route === undefined) {
      throw new RouterError('unknown_route', `there is no route named ${name}`);
    }
    const path = buildPath(route.pattern, params);
    const search = formatQuery(query);
    return search === '' ? path : `${path}?${search}`;
  }
}
