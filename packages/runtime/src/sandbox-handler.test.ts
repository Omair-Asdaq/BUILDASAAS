import { describe, expect, it } from 'vitest';
import { Tracer } from '@buildasaas/observability';

import { InMemoryEffectLedger, InMemoryRunStore, NO_PROVENANCE, RunExecutor, sandboxHandler } from './index.js';
import type { RunRequest } from './index.js';
import type { SandboxRunner } from '@buildasaas/sandbox';

const request: RunRequest = {
  runId: 'run-2',
  actor: 'agent:backend',
  kind: 'build',
  // Declared retry-safe: a non-zero exit is a definite failure, and this is the operator stating that
  // re-running the command cannot duplicate an external effect. Without the declaration a failed body
  // is unresolved and is not retried.
  stages: [{ key: 'test', action: 'sandbox_exec', resource: 'repo:y', retrySafe: true }],
};

describe('sandbox stage handler', () => {
  it('succeeds when the sandbox exits cleanly', async () => {
    const runner: SandboxRunner = {
      run: () => Promise.resolve({ exitCode: 0, stdout: 'all tests passed\n', stderr: '', timedOut: false, durationMs: 5 }),
    };
    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: { append: () => Promise.resolve({ seq: 1, hash: 'h' }) },
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers: { test: sandboxHandler(runner, { image: 'node:20', command: ['npm', 'test'] }) },
      resolveProvenance: NO_PROVENANCE,
    });

    const result = await exec.execute(request);
    expect(result.stages[0]).toMatchObject({ status: 'succeeded', detail: 'all tests passed' });
  });

  it('fails when the sandbox exits non-zero', async () => {
    const runner: SandboxRunner = {
      run: () => Promise.resolve({ exitCode: 2, stdout: '', stderr: '2 failing\n', timedOut: false, durationMs: 5 }),
    };
    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: { append: () => Promise.resolve({ seq: 1, hash: 'h' }) },
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers: { test: sandboxHandler(runner, { image: 'node:20', command: ['npm', 'test'] }) },
      resolveProvenance: NO_PROVENANCE,
    });

    const result = await exec.execute(request);
    expect(result.stages[0]?.status).toBe('failed');
    expect(result.stages[0]?.detail).toMatch(/exited 2/);
  });

  it('names the cause from the stream that carries it, not stderr alone', async () => {
    // `tsc` writes its diagnostics to **stdout**, so a detail built from stderr alone records
    // `exited 2` and discards 34 `error TS` lines (measured live 2026-10-12, Phase L pilot).
    const runner: SandboxRunner = {
      run: () =>
        Promise.resolve({
          exitCode: 2,
          stdout: "error TS2307: Cannot find module 'knex'.\n",
          stderr: '',
          timedOut: false,
          durationMs: 5,
        }),
    };
    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: { append: () => Promise.resolve({ seq: 1, hash: 'h' }) },
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers: { test: sandboxHandler(runner, { image: 'node:20', command: ['npm', 'test'] }) },
      resolveProvenance: NO_PROVENANCE,
    });

    const result = await exec.execute(request);
    expect(result.stages[0]?.status).toBe('failed');
    expect(result.stages[0]?.detail).toContain("Cannot find module 'knex'");
  });
});
