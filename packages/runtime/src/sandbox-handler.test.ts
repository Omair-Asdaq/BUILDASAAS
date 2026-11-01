import { describe, expect, it } from 'vitest';
import { Tracer } from '@buildasaas/observability';

import { InMemoryEffectLedger, InMemoryRunStore, NO_PROVENANCE, RunExecutor, sandboxHandler } from './index.js';
import type { RunRequest } from './index.js';
import type { SandboxRunner } from '@buildasaas/sandbox';

const request: RunRequest = {
  runId: 'run-2',
  actor: 'agent:backend',
  kind: 'build',
  // The request cannot independently establish that a real command is safe to repeat.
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
    const effects = new InMemoryEffectLedger();
    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: { append: () => Promise.resolve({ seq: 1, hash: 'h' }) },
      effects,
      runs: new InMemoryRunStore(),
      handlers: { test: sandboxHandler(runner, { image: 'node:20', command: ['npm', 'test'] }) },
      resolveProvenance: NO_PROVENANCE,
    });

    const result = await exec.execute(request);
    expect(result.stages[0]?.status).toBe('failed');
    expect(result.stages[0]?.detail).toMatch(/exited 2/);
    expect(await effects.claim({ runId: 'run-2', stageKey: 'test', effectKey: 'test' }, 'sandbox_exec', 'fixture-owner')).toBe('stalled');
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

  it('does not report success when the runner reports a timeout with a zero exit code', async () => {
    const runner: SandboxRunner = {
      run: () => Promise.resolve({ exitCode: 0, stdout: '', stderr: '', timedOut: true, durationMs: 5 }),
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
    expect(result.stages[0]?.status).toBe('unresolved');
    expect(result.stages[0]?.detail).toMatch(/timed out/i);
  });
});
