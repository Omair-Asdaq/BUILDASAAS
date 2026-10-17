import type { Clock } from '../clock.js';
import { isFinished } from '../runtime/instance.js';
import type { WorkflowStore } from '../store/store.js';

/** A store that can forget an instance and its history. */
export interface PurgeableStore extends WorkflowStore {
  delete(id: string): boolean;
}

export interface PurgeResult {
  readonly removed: readonly string[];
  readonly kept: number;
}

/**
 * Removes finished instances that finished more than `olderThanMs` ago, with their histories. Unfinished
 * instances are never removed, however old.
 */
export function purgeFinished(store: PurgeableStore, clock: Clock, olderThanMs: number): PurgeResult {
  const removed: string[] = [];
  let kept = 0;
  for (const instance of store.list()) {
    if (isFinished(instance.status) && clock.now() - instance.updatedAt > olderThanMs) {
      store.delete(instance.id);
      removed.push(instance.id);
    } else {
      kept += 1;
    }
  }
  return { removed, kept };
}
