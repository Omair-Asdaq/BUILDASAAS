import { errorResponse, json } from './http.js';
import type { Router } from './router.js';

interface Project {
  readonly id: string;
  readonly accountId: string;
  readonly name: string;
}

/** The demo service behind the gateway: projects per account, and exports that are expensive to run. */
export function registerRoutes(router: Router): void {
  const projects = new Map<string, Project>();
  let counter = 0;

  router.add({
    method: 'GET',
    pattern: '/projects',
    cacheable: true,
    handler: ({ accountId }) =>
      json(200, { projects: [...projects.values()].filter((project) => project.accountId === accountId) }),
  });

  router.add({
    method: 'GET',
    pattern: '/projects/:id',
    cacheable: true,
    handler: ({ accountId, params }) => {
      const project = projects.get(params.id ?? '');
      return project === undefined || project.accountId !== accountId
        ? errorResponse(404, 'not_found')
        : json(200, project);
    },
  });

  router.add({
    method: 'POST',
    pattern: '/projects',
    handler: ({ accountId, request }) => {
      const name = (request.body as { name?: unknown } | undefined)?.name;
      if (typeof name !== 'string' || name.trim() === '') {
        return errorResponse(400, 'name_required');
      }
      counter += 1;
      const project = { id: `p${String(counter)}`, accountId, name: name.trim() };
      projects.set(project.id, project);
      return json(201, project);
    },
  });

  router.add({
    method: 'POST',
    pattern: '/exports',
    cost: 5,
    handler: ({ accountId }) => json(202, { export: `exp-${accountId}`, status: 'queued' }),
  });
}
