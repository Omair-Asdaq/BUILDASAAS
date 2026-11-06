import type { PendingDispatch } from '@buildasaas/memory';
import { assertValidRunStages } from '@buildasaas/runtime';
import type { RunRequest } from '@buildasaas/runtime';
import { WORKFLOW_QUEUE } from '@buildasaas/workflow';
import type { WorkflowEngine, WorkflowJobOptions } from '@buildasaas/workflow';

/** A small bounded sweep; submitted jobs are revisited only if the run stays pending. */
export const DISPATCH_INTERVAL_MS = 2_000;
export const DISPATCH_RETRY_MS = 30_000;
export const DISPATCH_BATCH_SIZE = 100;

export interface PendingDispatchStore {
  listPendingDispatches(queue: string, limit?: number, retryAfterMs?: number): Promise<PendingDispatch[]>;
  markDispatchAttempt(runId: string): Promise<void>;
}

export interface PendingRunSubmitter {
  submit(request: RunRequest): Promise<'created' | 'existing'>;
}

export interface PendingRunWriter {
  requestNew(input: {
    runId: string; kind: string; actor: string; productId?: string;
    dispatchRequest?: unknown; dispatchOptions?: unknown; dispatchQueue?: string;
  }): Promise<boolean>;
  matchesDispatchRequest(runId: string, request: unknown, queue: string): Promise<boolean>;
}

/** Atomically records an internal request; retries are accepted only for identical data and queue. */
export async function submitPendingRun(
  runs: PendingRunWriter,
  engine: WorkflowEngine<RunRequest>,
  request: RunRequest,
): Promise<'created' | 'existing'> {
  const snapshot = JSON.parse(JSON.stringify(request)) as RunRequest;
  assertValidRunStages(snapshot.stages);
  const queue = engine.getQueueName?.() ?? WORKFLOW_QUEUE;
  const created = await runs.requestNew({
    runId: snapshot.runId, kind: snapshot.kind, actor: snapshot.actor,
    ...(snapshot.productId === undefined ? {} : { productId: snapshot.productId }),
    dispatchRequest: snapshot, dispatchOptions: engine.getJobOptions?.() ?? {}, dispatchQueue: queue,
  });
  if (created) return 'created';
  if (await runs.matchesDispatchRequest(snapshot.runId, snapshot, queue)) return 'existing';
  throw new Error(`run '${snapshot.runId}' already exists with a different or unavailable request`);
}

export interface DispatchReport {
  submitted: number;
  invalid: number;
  queueUnavailable: boolean;
}

function requestFor(row: PendingDispatch): RunRequest | null {
  if (row.request === null || typeof row.request !== 'object' || Array.isArray(row.request)) return null;
  const request = row.request as Partial<RunRequest>;
  if (request.runId !== row.runId || typeof request.actor !== 'string' ||
      typeof request.kind !== 'string' || !Array.isArray(request.stages)) return null;
  try {
    assertValidRunStages(request.stages);
  } catch {
    return null;
  }
  return request as RunRequest;
}

function optionsFor(value: unknown): WorkflowJobOptions | null {
  if (value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const options = value as Record<string, unknown>;
  if (Object.keys(options).some((key) => key !== 'attempts' && key !== 'backoffMs')) return null;
  if (options.attempts !== undefined && (!Number.isInteger(options.attempts) || (options.attempts as number) < 1)) return null;
  if (options.backoffMs !== undefined && (!Number.isInteger(options.backoffMs) || (options.backoffMs as number) < 0)) return null;
  return options;
}

/**
 * Submit durable pending requests using their run IDs. BullMQ deduplicates while a job with that ID
 * exists; the run store rejects execution of a terminal run. This is at-least-once dispatch, not an
 * exactly-once side-effect guarantee. A pending row stays durable until its worker starts it.
 */
export async function dispatchPendingRuns(
  runs: PendingDispatchStore,
  engine: WorkflowEngine<RunRequest>,
  options: { batchSize?: number; retryAfterMs?: number } = {},
): Promise<DispatchReport> {
  const queue = engine.getQueueName?.() ?? WORKFLOW_QUEUE;
  const rows = await runs.listPendingDispatches(queue, options.batchSize ?? DISPATCH_BATCH_SIZE, options.retryAfterMs ?? DISPATCH_RETRY_MS);
  const report: DispatchReport = { submitted: 0, invalid: 0, queueUnavailable: false };
  for (const row of rows) {
    const request = requestFor(row);
    const jobOptions = optionsFor(row.options);
    if (request === null || jobOptions === null) {
      report.invalid += 1;
      await runs.markDispatchAttempt(row.runId);
      continue;
    }
    try {
      await engine.start({ runId: row.runId, request, jobOptions });
    } catch {
      // An error can mean the queue accepted the job but its acknowledgment was lost. Leave the
      // durable request pending; retry the same job ID later without asserting which outcome occurred.
      report.queueUnavailable = true;
      break;
    }
    report.submitted += 1;
    await runs.markDispatchAttempt(row.runId);
  }
  return report;
}

/** Starts one non-overlapping sweep per worker. Stopping leaves pending rows for the next worker. */
export function startPendingDispatcher(
  runs: PendingDispatchStore,
  engine: WorkflowEngine<RunRequest>,
  onError: (error: unknown) => void,
  intervalMs = DISPATCH_INTERVAL_MS,
): () => void {
  let stopped = false;
  let active = false;
  let queueUnavailable = false;
  const tick = (): void => {
    if (stopped || active) return;
    active = true;
    void dispatchPendingRuns(runs, engine)
      .then((report) => {
        if (stopped) return;
        if (report.invalid > 0) onError(new Error(`${report.invalid} pending dispatch record(s) are invalid`));
        if (report.queueUnavailable && !queueUnavailable) onError(new Error('pending dispatch could not confirm queue insertion'));
        queueUnavailable = report.queueUnavailable;
      })
      .catch((error: unknown) => { if (!stopped) onError(error); })
      .finally(() => { active = false; });
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  tick();
  return () => { stopped = true; clearInterval(timer); };
}
