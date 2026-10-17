import type { Clock } from '../clock.js';
import { INSTANCE_STATUSES } from '../runtime/instance.js';
import type { InstanceStatus, WorkflowInstance } from '../runtime/instance.js';
import type { WorkflowStore } from '../store/store.js';

export interface InstanceQuery {
  status?: InstanceStatus | readonly InstanceStatus[];
  workflow?: string;
  createdAfter?: number;
}

export function findInstances(store: WorkflowStore, query: InstanceQuery = {}): WorkflowInstance[] {
  const statuses = query.status === undefined ? null : Array.isArray(query.status) ? query.status : [query.status];
  return store.list().filter(
    (instance) =>
      (statuses === null || statuses.includes(instance.status)) &&
      (query.workflow === undefined || instance.definition.name === query.workflow) &&
      (query.createdAfter === undefined || instance.createdAt > query.createdAfter),
  );
}

/** Instances waiting for a signal for longer than `ms`: the ones a person should look at. */
export function waitingLongerThan(store: WorkflowStore, clock: Clock, ms: number): WorkflowInstance[] {
  return store.list().filter((instance) => instance.status === 'waiting' && clock.now() - instance.updatedAt > ms);
}

/** How many instances are in each status; every status is listed, with 0 when none is in it. */
export function countByStatus(store: WorkflowStore): Record<InstanceStatus, number> {
  const counts = Object.fromEntries(INSTANCE_STATUSES.map((status) => [status, 0])) as Record<InstanceStatus, number>;
  for (const instance of store.list()) {
    counts[instance.status] += 1;
  }
  return counts;
}
