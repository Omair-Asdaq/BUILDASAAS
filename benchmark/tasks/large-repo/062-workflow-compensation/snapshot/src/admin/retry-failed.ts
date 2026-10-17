import type { Clock } from '../clock.js';
import { WorkflowError } from '../errors.js';
import type { WorkflowInstance } from '../runtime/instance.js';
import type { WorkflowStore } from '../store/store.js';

/**
 * Gives a failed instance another go at the step that failed: the step is pending again with no attempts,
 * the instance running, and nothing it had completed is run again. Only `failed` instances qualify.
 */
export function retryFailed(store: WorkflowStore, clock: Clock, id: string): WorkflowInstance {
  const instance = store.load(id);
  if (instance.status !== 'failed' || instance.failedStep === null) {
    throw new WorkflowError('not_cancellable', `instance ${id} is ${instance.status}, not failed`);
  }
  const state = instance.steps.find((step) => step.name === instance.failedStep);
  if (state !== undefined) {
    state.status = 'pending';
    state.attempts = 0;
    state.error = null;
  }
  const failedStep = instance.failedStep;
  instance.status = 'running';
  instance.error = null;
  instance.failedStep = null;
  instance.wakeAt = null;
  instance.updatedAt = clock.now();
  store.save(instance);
  store.append({ instanceId: id, type: 'step.retrying', at: clock.now(), detail: { step: failedStep, attempt: 0, delayMs: 0, error: 'retried by an operator' } });
  return store.load(id);
}
