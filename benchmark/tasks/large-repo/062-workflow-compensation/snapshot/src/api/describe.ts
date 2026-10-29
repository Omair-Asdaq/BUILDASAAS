import type { JsonValue } from '../json.js';
import { actionsOf, ROLES } from './permissions.js';

/** The API as a small OpenAPI-style document: paths, methods, what each needs, who may call it. */
export function describeApi(): JsonValue {
  const operations: { path: string; method: string; action: string; summary: string }[] = [
    { path: '/workflows/{name}/instances', method: 'post', action: 'start', summary: 'Start an instance' },
    { path: '/instances', method: 'get', action: 'read', summary: 'List instances, by status or workflow' },
    { path: '/instances/{id}', method: 'get', action: 'read', summary: 'One instance' },
    { path: '/instances/{id}/history', method: 'get', action: 'read', summary: "An instance's events" },
    { path: '/instances/{id}/signals/{signal}', method: 'post', action: 'signal', summary: 'Deliver a signal' },
    { path: '/instances/{id}/cancel', method: 'post', action: 'cancel', summary: 'Cancel an instance' },
    { path: '/run', method: 'post', action: 'operate', summary: 'Do all work that is due' },
  ];
  const paths: Record<string, Record<string, JsonValue>> = {};
  for (const operation of operations) {
    const path = paths[operation.path] ?? {};
    path[operation.method] = {
      summary: operation.summary,
      roles: ROLES.filter((role) => actionsOf(role).includes(operation.action)),
    };
    paths[operation.path] = path;
  }
  return { openapi: '3.1.0', info: { title: 'flowcraft', version: '1' }, paths };
}
