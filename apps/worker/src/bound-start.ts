import type { RunRequest, RunVerdict } from '@buildasaas/runtime';

export type DeliveryIdentityMode = 'legacy' | 'strict';
export type BoundStartOutcome = 'started' | 'canceled' | 'refused';

/** Strict mode is explicit during migration: legacy and running rows may lack their original intent. */
export function loadDeliveryIdentityMode(env: NodeJS.ProcessEnv): DeliveryIdentityMode {
  const value = env.WORKER_DELIVERY_IDENTITY?.trim() || 'legacy';
  if (value !== 'legacy' && value !== 'strict') {
    throw new Error('WORKER_DELIVERY_IDENTITY must be legacy or strict');
  }
  return value;
}

/** Capture the configured worker queue, never a queue name asserted by the delivery. */
export function createBoundStart(
  mode: DeliveryIdentityMode,
  runs: { startBound(runId: string, queue: string, request: unknown, attempt?: number): Promise<BoundStartOutcome> },
  queue: string,
): ((request: RunRequest, attempt?: number) => Promise<BoundStartOutcome>) | undefined {
  if (mode === 'legacy') return undefined;
  if (queue.trim() === '') throw new Error('bound delivery identity requires a non-empty worker queue');
  return (request, attempt) => runs.startBound(request.runId, queue, request, attempt);
}

/** Use the same configured queue for the transactional terminal verdict and event. */
export function createBoundFinish(
  mode: DeliveryIdentityMode,
  runs: { finishBound(input: { runId: string; queue: string; request: unknown; status: RunVerdict;
    reason?: string; attempt?: number }): Promise<void> },
  queue: string,
): ((request: RunRequest, status: RunVerdict, reason?: string, attempt?: number) => Promise<void>) | undefined {
  if (mode === 'legacy') return undefined;
  if (queue.trim() === '') throw new Error('bound delivery identity requires a non-empty worker queue');
  return (request, status, reason, attempt) => runs.finishBound({ runId: request.runId, queue, request, status,
    ...(reason === undefined ? {} : { reason }), ...(attempt === undefined ? {} : { attempt }) });
}
