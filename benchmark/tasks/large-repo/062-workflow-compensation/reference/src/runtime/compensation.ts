import { compensationRetryOf } from '../definition/types.js';
import type { RetryPolicy, TaskStep, WorkflowDefinition } from '../definition/types.js';
import type { CompensationSummary, WorkflowInstance } from './instance.js';

/** The reason a cancel gives the compensations it runs. */
export const CANCELLED = 'cancelled';

/** A task step that names a compensation handler. */
export type CompensableStep = TaskStep & { readonly compensate: string };

/** The step named `name` when it declares a compensation; `null` for a wait step or a task without one. */
export function compensableStep(definition: WorkflowDefinition, name: string): CompensableStep | null {
  const step = definition.steps.find((candidate) => candidate.name === name);
  return step?.kind === 'task' && step.compensate !== undefined ? (step as CompensableStep) : null;
}

/** Whether stopping the instance now has anything to undo: a completed step declares a compensation. */
export function hasCompensations(definition: WorkflowDefinition, instance: WorkflowInstance): boolean {
  return instance.completed.some((name) => compensableStep(definition, name) !== null);
}

/** The summary a compensation starts with; `failedStep` is `null` for a cancel. */
export function beginSummary(reason: string, failedStep: string | null): CompensationSummary {
  return { reason, failedStep, compensated: [], skipped: [], failed: null };
}

/**
 * The completed step to handle next: the most recently completed one not yet compensated or skipped. `null`
 * once every completed step has been handled.
 */
export function nextToHandle(instance: WorkflowInstance): string | null {
  const summary = instance.compensation;
  if (summary === null) {
    return null;
  }
  for (let index = instance.completed.length - 1; index >= 0; index -= 1) {
    const name = instance.completed[index];
    if (name !== undefined && !summary.compensated.includes(name) && !summary.skipped.includes(name)) {
      return name;
    }
  }
  return null;
}

export function compensationPolicy(definition: WorkflowDefinition, step: CompensableStep): RetryPolicy {
  return compensationRetryOf(definition, step);
}
