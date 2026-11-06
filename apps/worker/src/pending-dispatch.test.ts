import type { PendingDispatch } from '@buildasaas/memory';
import type { RunRequest } from '@buildasaas/runtime';
import type { WorkflowEngine } from '@buildasaas/workflow';
import { describe, expect, it } from 'vitest';

import { dispatchPendingRuns, submitPendingRun } from './pending-dispatch.js';

const request: RunRequest = { runId: 'run-one', actor: 'operator', kind: 'build',
  stages: [{ key: 'work', action: 'read', resource: 'fixture' }] };

describe('pending dispatch', () => {
  it('refuses duplicate keys before persisting an internal request', async () => {
    let writes = 0;
    const engine: WorkflowEngine<RunRequest> = {
      start: () => Promise.resolve(), signal: () => Promise.resolve(), status: () => Promise.resolve('pending'),
    };
    const runs = { requestNew: () => { writes += 1; return Promise.resolve(true); },
      matchesDispatchRequest: () => Promise.resolve(false) };
    await expect(submitPendingRun(runs, engine, { ...request, stages: [request.stages[0]!, request.stages[0]!] }))
      .rejects.toThrow(/duplicate stage key/);
    expect(writes).toBe(0);
  });

  it('retries an unconfirmed queue insertion with the same ID and original retry policy', async () => {
    const row: PendingDispatch = { runId: request.runId, request, options: { attempts: 5, backoffMs: 50 } };
    const marked: string[] = [];
    const sent: unknown[] = [];
    let fail = true;
    const store = {
      listPendingDispatches: () => Promise.resolve([row]),
      markDispatchAttempt: (id: string) => { marked.push(id); return Promise.resolve(); },
    };
    const engine: WorkflowEngine<RunRequest> = {
      start: (input) => {
        sent.push(input);
        return fail ? Promise.reject(new Error('acknowledgment lost')) : Promise.resolve();
      },
      signal: () => Promise.resolve(), status: () => Promise.resolve('pending'),
    };
    expect(await dispatchPendingRuns(store, engine)).toMatchObject({ submitted: 0, queueUnavailable: true });
    expect(marked).toEqual([]);
    fail = false;
    expect(await dispatchPendingRuns(store, engine)).toMatchObject({ submitted: 1, queueUnavailable: false });
    expect(marked).toEqual(['run-one']);
    expect(sent).toEqual([
      { runId: 'run-one', request, jobOptions: { attempts: 5, backoffMs: 50 } },
      { runId: 'run-one', request, jobOptions: { attempts: 5, backoffMs: 50 } },
    ]);
  });

  it('does not enqueue malformed or mismatched persisted records', async () => {
    const rows: PendingDispatch[] = [
      { runId: 'wrong', request, options: {} },
      { runId: 'run-one', request, options: { attempts: 0 } },
      { runId: 'run-one', request: { ...request, stages: [request.stages[0]!, request.stages[0]!] }, options: {} },
    ];
    const marked: string[] = [];
    let sent = 0;
    const report = await dispatchPendingRuns({
      listPendingDispatches: () => Promise.resolve(rows),
      markDispatchAttempt: (id) => { marked.push(id); return Promise.resolve(); },
    }, {
      start: () => { sent++; return Promise.resolve(); },
      signal: () => Promise.resolve(), status: () => Promise.resolve('pending'),
    });
    expect(report).toEqual({ submitted: 0, invalid: 3, queueUnavailable: false });
    expect(sent).toBe(0);
    expect(marked).toEqual(['wrong', 'run-one', 'run-one']);
  });
});
