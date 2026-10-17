import type { Route } from './routes.js';

/** One line per route, in the order added: `GET     /users/:id  users.show`. */
export function describeRoutes(routes: readonly Route[]): string {
  const width = Math.max(0, ...routes.map((route) => route.pattern.source.length));
  return routes
    .map((route) =>
      `${(route.method === '*' ? 'ALL' : route.method).padEnd(7)} ${route.pattern.source.padEnd(width)}  ${route.name ?? ''}`.trimEnd(),
    )
    .join('\n');
}
