import type { WorkflowStore } from '../store/store.js';

/** When the next retry of any instance is due; `null` when none waits on the clock. */
export function nextWakeAt(store: WorkflowStore): number | null {
  let next: number | null = null;
  for (const instance of store.list()) {
    const due = instance.status === 'running' || instance.status === 'compensating';
    if (due && instance.wakeAt !== null && (next === null || instance.wakeAt < next)) {
      next = instance.wakeAt;
    }
  }
  return next;
}

/** The instances whose next attempt is due at or before `time`, in the order they are due. */
export function dueBy(store: WorkflowStore, time: number): string[] {
  return store
    .list()
    .filter((instance) => (instance.status === 'running' || instance.status === 'compensating') && (instance.wakeAt ?? Number.NEGATIVE_INFINITY) <= time)
    .sort((a, b) => (a.wakeAt ?? 0) - (b.wakeAt ?? 0))
    .map((instance) => instance.id);
}
