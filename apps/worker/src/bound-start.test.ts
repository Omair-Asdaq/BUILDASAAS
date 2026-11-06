import { describe, expect, it, vi } from 'vitest';
import type { RunRequest } from '@buildasaas/runtime';

import { createBoundFinish, createBoundStart, loadDeliveryIdentityMode } from './bound-start.js';

describe('worker delivery identity configuration', () => {
  it('leaves legacy behavior unchanged unless strict mode is explicitly selected', () => {
    expect(loadDeliveryIdentityMode({})).toBe('legacy');
    expect(loadDeliveryIdentityMode({ WORKER_DELIVERY_IDENTITY: 'legacy' })).toBe('legacy');
    expect(loadDeliveryIdentityMode({ WORKER_DELIVERY_IDENTITY: 'strict' })).toBe('strict');
    expect(() => loadDeliveryIdentityMode({ WORKER_DELIVERY_IDENTITY: 'strcit' })).toThrow(/legacy or strict/);
  });

  it('passes the configured queue and full request to the strict store', async () => {
    const startBound = vi.fn((_id: string, _queue: string, _request: unknown, _attempt?: number) =>
      Promise.resolve('started' as const));
    const request: RunRequest = { runId: 'fixture', actor: 'operator', kind: 'build',
      stages: [{ key: 'work', action: 'read', resource: 'fixture' }] };
    expect(createBoundStart('legacy', { startBound }, 'queue-a')).toBeUndefined();
    const bound = createBoundStart('strict', { startBound }, 'queue-a');
    expect(bound).toBeDefined();
    expect(await bound?.(request, 2)).toBe('started');
    expect(startBound).toHaveBeenCalledTimes(1);
    expect(startBound).toHaveBeenCalledWith('fixture', 'queue-a', request, 2);
    expect(() => createBoundStart('strict', { startBound }, ' ')).toThrow(/non-empty worker queue/);
  });

  it('passes the same configured queue and terminal verdict to the strict store', async () => {
    const finishBound = vi.fn((_input: unknown) => Promise.resolve());
    const request: RunRequest = { runId: 'fixture', actor: 'operator', kind: 'build',
      stages: [{ key: 'work', action: 'read', resource: 'fixture' }] };
    expect(createBoundFinish('legacy', { finishBound }, 'queue-a')).toBeUndefined();
    const finish = createBoundFinish('strict', { finishBound }, 'queue-a');
    await finish?.(request, 'failed', 'fixture failure', 2);
    expect(finishBound).toHaveBeenCalledWith({ runId: 'fixture', queue: 'queue-a', request,
      status: 'failed', reason: 'fixture failure', attempt: 2 });
    expect(() => createBoundFinish('strict', { finishBound }, ' ')).toThrow(/non-empty worker queue/);
  });
});
