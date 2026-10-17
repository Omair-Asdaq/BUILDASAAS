import type { Clock } from '../clock.js';
import { isFinished } from '../runtime/instance.js';
import type { WorkflowInstance } from '../runtime/instance.js';
import type { WorkflowStore } from '../store/store.js';

export interface SlaTarget {
  readonly workflow: string;
  /** How long an instance may take, start to finish. */
  readonly withinMs: number;
}

export interface SlaBreach {
  readonly instanceId: string;
  readonly workflow: string;
  /** How long it took, or has taken so far. */
  readonly elapsedMs: number;
  readonly finished: boolean;
}

function elapsed(instance: WorkflowInstance, clock: Clock): number {
  return (isFinished(instance.status) ? instance.updatedAt : clock.now()) - instance.createdAt;
}

/** Every instance, finished or not, that took or is taking longer than its workflow's target. */
export function breaches(store: WorkflowStore, clock: Clock, targets: readonly SlaTarget[]): SlaBreach[] {
  const byWorkflow = new Map(targets.map((target) => [target.workflow, target.withinMs]));
  const out: SlaBreach[] = [];
  for (const instance of store.list()) {
    const limit = byWorkflow.get(instance.definition.name);
    if (limit === undefined) {
      continue;
    }
    const took = elapsed(instance, clock);
    if (took > limit) {
      out.push({ instanceId: instance.id, workflow: instance.definition.name, elapsedMs: took, finished: isFinished(instance.status) });
    }
  }
  return out;
}

/** The `p`th percentile (nearest rank, 0 < p ≤ 100) of the finished instances' durations; `null` with none. */
export function durationPercentile(store: WorkflowStore, workflow: string, p: number): number | null {
  const durations = store
    .list()
    .filter((instance) => instance.definition.name === workflow && instance.status === 'completed')
    .map((instance) => instance.updatedAt - instance.createdAt)
    .sort((a, b) => a - b);
  if (durations.length === 0) {
    return null;
  }
  const rank = Math.max(1, Math.ceil((p / 100) * durations.length));
  return durations[rank - 1] ?? null;
}
