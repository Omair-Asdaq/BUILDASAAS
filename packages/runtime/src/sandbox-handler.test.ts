import { describe, expect, it } from 'vitest';
import { Tracer } from '@buildasaas/observability';

import { InMemoryEffectLedger, InMemoryRunStore, NO_PROVENANCE, RunExecutor, sandboxHandler } from './index.js';
import type { RunRequest, SandboxStageConfig } from './index.js';
import type { SandboxRunner } from '@buildasaas/sandbox';

/**
 * The registration these tests use. `authorization` is required: a sandbox handler has to say which
 * resource its command is about, and the request below names the same one so the stage is not refused.
 */
const sandboxConfig: SandboxStageConfig = {
  image: 'node:20',
  command: ['npm', 'test'],
  authorization: { resource: 'repo:y' },
};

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
      handlers: { test: sandboxHandler(runner, sandboxConfig) },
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
      handlers: { test: sandboxHandler(runner, sandboxConfig) },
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
      handlers: { test: sandboxHandler(runner, sandboxConfig) },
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
      handlers: { test: sandboxHandler(runner, sandboxConfig) },
      resolveProvenance: NO_PROVENANCE,
    });
    const result = await exec.execute(request);
    expect(result.stages[0]?.status).toBe('unresolved');
    expect(result.stages[0]?.detail).toMatch(/timed out/i);
  });

  /**
   * What a command is *about* is the operator's decision, so the registration names it and the executor
   * refuses a cheaper label. A registration that names nothing is no longer constructible at all, which
   * is the second half of this block: the unbound sandbox handler is gone rather than documented.
   */
  describe('a declared authorization resource', () => {
    const countingRunner = (): SandboxRunner & { calls: number } => {
      const counted = {
        calls: 0,
        run: () => {
          counted.calls += 1;
          return Promise.resolve({ exitCode: 0, stdout: 'ok\n', stderr: '', timedOut: false, durationMs: 1 });
        },
      };
      return counted;
    };

    function execWith(runner: SandboxRunner, stage: RunRequest['stages'][number]) {
      const allowed: string[] = [];
      const exec = new RunExecutor({
        tracer: new Tracer(),
        policy: {
          authorize: (input) => {
            allowed.push(`${input.action} ${input.resource}`);
            return input.action === 'sandbox_exec'
              ? { result: 'allow', reason: 'fixture allow', at: 'now' }
              : { result: 'deny', reason: 'fixture deny', at: 'now' };
          },
        },
        eventLog: { append: () => Promise.resolve({ seq: 1, hash: 'h' }) },
        effects: new InMemoryEffectLedger(),
        runs: new InMemoryRunStore(),
        handlers: {
          test: sandboxHandler(runner, {
            image: 'node:20',
            command: ['npm', 'test'],
            authorization: { resource: 'sandbox:tests' },
          }),
        },
        resolveProvenance: NO_PROVENANCE,
      });
      return { allowed, result: exec.execute({ ...request, stages: [stage] }) };
    }

    it('denies a forged action before the runner is invoked', async () => {
      const runner = countingRunner();
      const { allowed, result } = execWith(runner, {
        key: 'test',
        action: 'read',
        resource: 'sandbox:tests',
      });

      expect((await result).stages[0]?.status).toBe('denied');
      expect(runner.calls).toBe(0);
      // No policy decision was even asked for: the binding is the refusal.
      expect(allowed).toEqual([]);
    });

    it('denies a forged resource before the runner is invoked', async () => {
      const runner = countingRunner();
      const { allowed, result } = execWith(runner, {
        key: 'test',
        action: 'sandbox_exec',
        resource: 'sandbox:production',
      });

      expect((await result).stages[0]?.status).toBe('denied');
      expect(runner.calls).toBe(0);
      expect(allowed).toEqual([]);
    });

    it('runs the command when the stage requests the declared action and resource', async () => {
      const runner = countingRunner();
      const { allowed, result } = execWith(runner, {
        key: 'test',
        action: 'sandbox_exec',
        resource: 'sandbox:tests',
      });

      expect((await result).stages[0]?.status).toBe('succeeded');
      expect(runner.calls).toBe(1);
      expect(allowed).toEqual(['sandbox_exec sandbox:tests']);
    });

    /**
     * The type says `authorization` is required; a JavaScript caller or a stale build can still omit it,
     * so the construction refuses it too. A handler that quietly bound nothing would be reachable on
     * whatever label the stage carried, which is the gap this closes.
     */
    it('cannot be constructed without a resource', () => {
      const runner = countingRunner();
      const refuse = (config: unknown): unknown =>
        sandboxHandler(runner, config as SandboxStageConfig);

      expect(() => refuse({ image: 'node:20', command: ['npm', 'test'] })).toThrow(
        /authorization\.resource/,
      );
      expect(() => refuse({ image: 'node:20', command: ['npm', 'test'], authorization: {} })).toThrow(
        /authorization\.resource/,
      );
      expect(() =>
        refuse({ image: 'node:20', command: ['npm', 'test'], authorization: { resource: '  ' } }),
      ).toThrow(/authorization\.resource/);
    });
  });
});

describe('sandbox stage handler and an in-flight cancellation', () => {
  it('aborts the running command, keeps its claim and starts nothing further', async () => {
    const records = new InMemoryRunStore();
    const effects = new InMemoryEffectLedger();
    const signals: (AbortSignal | undefined)[] = [];
    let commands = 0;
    // A command that sleeps until it is stopped: only the signal settles it.
    const runner: SandboxRunner = {
      run: (input) => {
        commands += 1;
        signals.push(input.signal);
        return new Promise((_resolve, reject) => {
          if (input.signal === undefined) {
            return;
          }
          input.signal.addEventListener(
            'abort',
            () => reject(new Error('the sandbox command was stopped')),
            { once: true },
          );
        });
      },
    };
    let secondRan = false;
    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: { append: () => Promise.resolve({ seq: 1, hash: 'h' }) },
      effects,
      runs: records,
      handlers: {
        test: sandboxHandler(runner, sandboxConfig),
        again: {
          run: () => {
            secondRan = true;
            return Promise.resolve({ detail: 'never' });
          },
        },
      },
      resolveProvenance: NO_PROVENANCE,
    });

    // One run id for the request, the intent and the claim: an intent written for another id would
    // cancel nothing, and the test would be waiting on a body nothing can stop.
    const runId = 'run-2-inflight';
    const cancel = setTimeout(() => {
      void records.requestCancel(runId, { actor: 'operator', reason: 'stop' }).catch(() => undefined);
    }, 20);
    const result = await exec.execute({
      ...request,
      runId,
      stages: [
        request.stages[0] as RunRequest['stages'][number],
        { key: 'again', action: 'sandbox_exec', resource: 'repo:y', retrySafe: true },
      ],
    });
    clearTimeout(cancel);

    // The handler forwarded the attempt's signal to the runner, so the command could be stopped.
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeDefined();
    expect(commands).toBe(1);
    expect(secondRan).toBe(false);
    // The command's outcome is unknown, so the stage is unresolved and its claim stays — never released
    // by a cancellation, even though this stage declared itself retry-safe.
    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.status).toBe('unresolved');
    expect(result.stages[0]?.detail).toContain('aborted');
    expect(
      await effects.claim({ runId, stageKey: 'test', effectKey: 'test' }, 'write', 'later'),
    ).toBe('stalled');
  }, 10_000);
});
