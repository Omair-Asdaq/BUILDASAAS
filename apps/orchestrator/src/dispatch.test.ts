import type { RunRequest } from '@buildasaas/runtime';
import type { WorkflowEngine } from '@buildasaas/workflow';
import { describe, expect, it } from 'vitest';

import { startRun } from './index.js';
import type { RunIntentStore } from './index.js';

describe('startRun', () => {
  it('does not enqueue a second request when the run ID is already reserved', async () => {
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
    const request: RunRequest = { runId: 'same', actor: 'tester', kind: 'build', stages: [] };
    const outcomes = await Promise.allSettled([
      startRun(engine, runs, request),
      startRun(engine, runs, { ...request, kind: 'research' }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
    expect(reserved).toBe(true);
    expect(enqueued).toBe(1);
  });
  it('records the intent before enqueueing, so a lost job leaves a pending run', async () => {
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
    };
    const intents: unknown[] = [];
    const runs: RunIntentStore = {
      requestNew: (input) => {
        order.push('intent');
        intents.push(input);
        return Promise.resolve(true);
      },
    };
    const request: RunRequest = { runId: 'run-1', actor: 'tester', kind: 'build', stages: [] };

    await startRun(engine, runs, request);

    // The write comes first: that ordering is what makes a lost job detectable rather than invisible
    // (R55), and it is not something the worker reads, so it reintroduces no write-then-enqueue race.
    expect(order).toEqual(['intent', 'enqueue:run-1']);
    expect(intents).toEqual([{ runId: 'run-1', kind: 'build', actor: 'tester' }]);
    expect(seen).toEqual([{ runId: 'run-1', request }]);
  });
});
