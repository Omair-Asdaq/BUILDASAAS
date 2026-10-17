/** The HTTP API, for documentation pages: method, path, and what the caller needs. */
export const API_DESCRIPTION: readonly { method: string; path: string; needs: string; summary: string }[] = [
  { method: 'POST', path: '/check', needs: 'audit on the resource, to ask about someone else', summary: 'Decide one check' },
  { method: 'GET', path: '/resources/{id}/who-can/{action}', needs: 'admin on the resource', summary: 'Users who may do an action' },
  { method: 'GET', path: '/resources/{id}/explain/{principal}/{action}', needs: 'admin on the resource', summary: 'Why a check came out as it did' },
  { method: 'POST', path: '/bindings', needs: 'admin on the scope', summary: 'Give a role on a resource' },
  { method: 'DELETE', path: '/bindings/{id}', needs: "admin on the binding's scope", summary: 'Take a binding away' },
  { method: 'POST', path: '/resources', needs: 'create on the parent', summary: 'Add a resource' },
  { method: 'GET', path: '/me/accessible/{action}', needs: 'nothing', summary: "The caller's accessible resources" },
];

export function apiMarkdown(): string {
  return ['| Method | Path | Needs | |', '|---|---|---|---|', ...API_DESCRIPTION.map((route) => `| ${route.method} | \`${route.path}\` | ${route.needs} | ${route.summary} |`)].join('\n');
}
