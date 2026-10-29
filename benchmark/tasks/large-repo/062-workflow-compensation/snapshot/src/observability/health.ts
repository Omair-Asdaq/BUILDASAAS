import type { Clock } from '../clock.js';
import { isFinished } from '../runtime/instance.js';
import type { WorkflowStore } from '../store/store.js';

export interface Health {
  readonly instances: number;
  readonly unfinished: number;
  /** Running instances whose next attempt was due more than `overdueAfterMs` ago: the engine is not keeping up. */
  readonly overdue: readonly string[];
  /** The longest any instance has been waiting for a signal, in ms; `null` when none waits. */
  readonly longestWaitMs: number | null;
  readonly healthy: boolean;
}

export function health(store: WorkflowStore, clock: Clock, overdueAfterMs = 60_000): Health {
  const now = clock.now();
  const all = store.list();
  const overdue = all
    .filter((instance) => instance.status === 'running' && instance.wakeAt !== null && now - instance.wakeAt > overdueAfterMs)
    .map((instance) => instance.id);
  const waits = all.filter((instance) => instance.status === 'waiting').map((instance) => now - instance.updatedAt);
  return {
    instances: all.length,
    unfinished: all.filter((instance) => !isFinished(instance.status)).length,
    overdue,
    longestWaitMs: waits.length === 0 ? null : Math.max(...waits),
    healthy: overdue.length === 0,
  };
}
