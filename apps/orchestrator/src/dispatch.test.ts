import type { RunRequest } from '@buildasaas/runtime';
import type { WorkflowEngine } from '@buildasaas/workflow';
import { describe, expect, it } from 'vitest';

import { startRun } from './index.js';
import type { RunIntentStore } from './index.js';

const stage = { key: 'work', action: 'read', resource: 'fixture' };

describe('startRun', () => {
  it('refuses duplicate keys before reserving an intent', async () => {
    let writes = 0;
    const engine: WorkflowEngine<RunRequest> = {
      start: () => Promise.resolve(), signal: () => Promise.resolve(), status: () => Promise.resolve('pending'),
    };
    const runs: RunIntentStore = { requestNew: () => { writes += 1; return Promise.resolve(true); } };
    await expect(startRun(engine, runs, { runId: 'bad', actor: 'tester', kind: 'build', stages: [stage, stage] }))
      .rejects.toThrow(/duplicate stage key/);
    expect(writes).toBe(0);
  });
  it('does not accept a second request when the run ID is already reserved', async () => {
    let enqueued = 0;
    let reserved = false;
    const engine: WorkflowEngine<RunRequest> = {
      start: () => { enqueued++; return Promise.resolve(); },
      signal: () => Promise.resolve(),
      status: () => Promise.resolve('pending'),
    };
    const runs: RunIntentStore = {
      requestNew: () => {
        if (reserved) return Promise.resolve(false);
        reserved = true;
        return Promise.resolve(true);
      },
    };
    const request: RunRequest = { runId: 'same', actor: 'tester', kind: 'build', stages: [stage] };
    const outcomes = await Promise.allSettled([
      startRun(engine, runs, request),
      startRun(engine, runs, { ...request, kind: 'research' }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
    expect(reserved).toBe(true);
    expect(enqueued).toBe(0);
  });
  it('records the complete request and retry settings for a worker to dispatch', async () => {
    const order: string[] = [];
    const seen: { runId: string; request: RunRequest }[] = [];
    const engine: WorkflowEngine<RunRequest> = {
      start: (options) => {
        order.push(`enqueue:${options.runId}`);
        seen.push(options);
        return Promise.resolve();
      },
      signal: () => Promise.resolve(),
      status: () => Promise.resolve('pending'),
      getJobOptions: () => ({ attempts: 4, backoffMs: 250 }),
    };
    const intents: unknown[] = [];
    const runs: RunIntentStore = {
      requestNew: (input) => {
        order.push('intent');
        intents.push(input);
        return Promise.resolve(true);
      },
    };
    const request: RunRequest = { runId: 'run-1', actor: 'tester', kind: 'build', stages: [stage] };

    await startRun(engine, runs, request);

    expect(order).toEqual(['intent']);
    expect(intents).toEqual([{ runId: 'run-1', kind: 'build', actor: 'tester', dispatchRequest: request, dispatchOptions: { attempts: 4, backoffMs: 250 }, dispatchQueue: 'buildasaas-workflow' }]);
    expect(seen).toEqual([]);
  });

  it('snapshots the request before an asynchronous reservation can observe caller mutation', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let recorded: unknown;
    const engine: WorkflowEngine<RunRequest> = {
      start: () => Promise.resolve(), signal: () => Promise.resolve(), status: () => Promise.resolve('pending'),
    };
    const runs: RunIntentStore = {
      requestNew: async (input) => { await gate; recorded = input.dispatchRequest; return true; },
    };
    const request: RunRequest = { runId: 'run-snapshot', actor: 'tester', kind: 'build', stages: [stage] };
    const pending = startRun(engine, runs, request);
    request.stages.push({ key: 'changed', action: 'write', resource: 'workspace' });
    release();
    await pending;
    expect(recorded).toMatchObject({ stages: [stage] });
  });
});
