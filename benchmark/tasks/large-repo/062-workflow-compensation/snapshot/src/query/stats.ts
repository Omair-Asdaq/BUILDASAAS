import { isFinished } from '../runtime/instance.js';
import type { WorkflowStore } from '../store/store.js';

export interface WorkflowStats {
  readonly workflow: string;
  readonly instances: number;
  readonly finished: number;
  readonly completed: number;
  /** Completed over finished; `null` until one has finished. */
  readonly successRatio: number | null;
  /** Mean attempts per step that ran at least once. */
  readonly meanAttempts: number | null;
  /** Mean time from start to the last save, over the finished instances. */
  readonly meanDurationMs: number | null;
}

function mean(values: readonly number[]): number | null {
  return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Per workflow name, from the stored instances. */
export function workflowStats(store: WorkflowStore): WorkflowStats[] {
  const byName = new Map<string, ReturnType<WorkflowStore['list']>>();
  for (const instance of store.list()) {
    const list = byName.get(instance.definition.name) ?? [];
    list.push(instance);
    byName.set(instance.definition.name, list);
  }
  return [...byName.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([workflow, instances]) => {
      const finished = instances.filter((instance) => isFinished(instance.status));
      const completed = finished.filter((instance) => instance.status === 'completed');
      const attempts = instances.flatMap((instance) => instance.steps.filter((step) => step.attempts > 0).map((step) => step.attempts));
      return {
        workflow,
        instances: instances.length,
        finished: finished.length,
        completed: completed.length,
        successRatio: finished.length === 0 ? null : completed.length / finished.length,
        meanAttempts: mean(attempts),
        meanDurationMs: mean(finished.map((instance) => instance.updatedAt - instance.createdAt)),
      };
    });
}
