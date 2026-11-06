import type { EventSink, RunExecutor, RunRequest } from '@buildasaas/runtime';
import type { Alert, AlertSink } from '@buildasaas/observability';
import { WORKFLOW_QUEUE } from '@buildasaas/workflow';
import type { WorkflowJobData } from '@buildasaas/workflow';

export * from './maintenance.js';

export const APP_NAME = 'worker';
export const QUEUE = WORKFLOW_QUEUE;

export function queueName(): string {
  return QUEUE;
}

/**
 * The first reader the alert rules have had (R39/R40): an alert becomes a durable event, so it is in
 * the audit trail rather than in a returned array nobody consumes.
 *
 * A real notification channel (email, chat, pager) is deliberately out of scope; this makes the
 * signal durable and reviewable, which is the part that was missing.
 */
export function eventLogAlertSink(sink: EventSink): AlertSink {
  return {
    raise: (alert: Alert) =>
      sink.append({ actor: 'system', type: 'alert.raised', payload: alert }).then(() => undefined),
  };
}

/** Named jobs the worker handles in addition to runs, keyed by job name. */
export type ProcessorJobs = Record<string, () => Promise<void>>;

/**
 * Builds a BullMQ processor that executes the run request the job carries.
 *
 * The request travels in the payload (ADR 0010), so the processor needs nothing the producer wrote
 * to the database and cannot race a write it never reads. A job without a request fails loudly
 * rather than executing an invented run — which is also why a scheduled job must be registered by
 * name: it carries no request and is not a run.
 */
export function buildProcessor(
  executor: RunExecutor,
  jobs: ProcessorJobs = {},
  hooks: { beforeRun?: () => Promise<void> } = {},
): (
  data: WorkflowJobData<RunRequest>,
  jobName?: string,
  attempt?: number,
  maxAttempts?: number,
) => Promise<void> {
  return async (data, jobName, attempt, maxAttempts) => {
    // Own-property lookup only: `jobs['constructor']` (or 'toString') reads through the prototype
    // chain and would resolve a truthy non-job, so a job name that names nothing must not.
    const named =
      jobName === undefined || !Object.hasOwn(jobs, jobName) ? undefined : jobs[jobName];
    if (named !== undefined) {
      if (data.request !== undefined) {
        throw new Error('workflow job cannot carry a run request and a registered maintenance job name');
      }
      await named();
      return;
    }

    if (data.request === undefined) {
      throw new Error(`workflow job '${data.runId}' carries no run request (ADR 0010)`);
    }
    // Queue data is JSON. Detach the request before any asynchronous hook or identity check so a
    // caller retaining the delivery object cannot alter the request the executor later runs.
    const request = JSON.parse(JSON.stringify(data.request)) as RunRequest;
    if (request.runId !== data.runId) {
      throw new Error('workflow job run ID mismatch between envelope and request');
    }
    // E.g. refresh the operator's kill switches, so a switch engaged since the last tick applies to
    // this run's very first stage.
    await hooks.beforeRun?.();
    // A throw on a non-final delivery is retried by the queue, so the executor must not close the
    // run with `unresolved` (the retry's verdict would then be ignored).
    const finalAttempt =
      attempt === undefined || maxAttempts === undefined ? true : attempt + 1 >= maxAttempts;
    await executor.execute(request, {
      ...(attempt === undefined ? {} : { attempt }),
      finalAttempt,
    });
  };
}
