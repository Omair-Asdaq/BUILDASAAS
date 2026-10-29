import { workflow } from './builder.js';
import type { RetryPolicy, WorkflowDefinition } from './types.js';

/** Three retries, a second apart and doubling: what most calls to another service want. */
export const STANDARD_RETRY: RetryPolicy = { maxAttempts: 4, initialDelayMs: 1_000, backoff: 'exponential', maxDelayMs: 30_000 };

/** Prepare a request, wait for a person to approve it, then carry it out. */
export function approvalFlow(name: string, handlers: { prepare: string; execute: string }): WorkflowDefinition {
  return workflow(name)
    .task('prepare', handlers.prepare, { retry: STANDARD_RETRY })
    .wait('approval', 'approved')
    .task('execute', handlers.execute, {
      retry: STANDARD_RETRY,
      input: { request: '$.steps.prepare.output', approval: '$.signals.approved' },
    })
    .build();
}

/** A job split into fetch, transform and load, each retried on its own. */
export function pipelineFlow(name: string, handlers: { fetch: string; transform: string; load: string }): WorkflowDefinition {
  return workflow(name)
    .retry(STANDARD_RETRY)
    .task('fetch', handlers.fetch)
    .task('transform', handlers.transform, { input: { rows: '$.steps.fetch.output' } })
    .task('load', handlers.load, { input: { rows: '$.steps.transform.output' } })
    .build();
}

/** One step per handler, in order, each reading the previous step's output. */
export function chainFlow(name: string, handlers: readonly string[]): WorkflowDefinition {
  const builder = workflow(name).retry(STANDARD_RETRY);
  handlers.forEach((handler, index) => {
    const step = `step-${index + 1}`;
    builder.task(step, handler, index === 0 ? {} : { input: { previous: `$.steps.step-${index}.output` } });
  });
  return builder.build();
}
