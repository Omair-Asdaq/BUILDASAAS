import { Tracer } from '@buildasaas/observability';
import { describe, expect, it } from 'vitest';

import { InMemoryEffectLedger, InMemoryEventSink, InMemoryRunStore, NO_PROVENANCE, RunExecutor } from './index.js';
import type { EffectLedger, EventSink, RunRequest, StageHandler } from './index.js';

/**
 * R6/R7: a job delivered twice must not apply its external effect twice.
 *
 * The first test was written before the ledger existed and failed with `expected 2 to be 1`. The
 * remaining tests pin terminal-run refusal and the handling of claims whose outcome is unknown.
 */
describe('stage idempotency', () => {
  const request: RunRequest = {
    runId: 'run-1',
    actor: 'tester',
    kind: 'build',
    stages: [{ key: 'build', action: 'sandbox_exec', resource: 'repo' }],
  };

  function build(handler: StageHandler, effects: EffectLedger) {
    const sink = new InMemoryEventSink();
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: sink,
      handlers: { build: handler },
      effects,
      runs: new InMemoryRunStore(),
      resolveProvenance: NO_PROVENANCE,
    });
    return { executor, sink };
  }

  it('does not create an applied effect by completing a missing in-memory claim', async () => {
    const ledger = new InMemoryEffectLedger();
    const key = { runId: 'missing-run', stageKey: 'build', effectKey: 'build' };
    await expect(ledger.complete(key, 'unrecorded', 'owner-a')).rejects.toThrow(/claim is missing/);
    expect(await ledger.claim(key, 'first legitimate claim', 'owner-a')).toBe('claimed');
  });

  it('does not let a stale owner complete or release a newer in-memory claim', async () => {
    const ledger = new InMemoryEffectLedger();
    const key = { runId: 'owner-run', stageKey: 'build', effectKey: 'build' };
    expect(await ledger.claim(key, 'first', 'owner-a')).toBe('claimed');
    await ledger.release(key, 'owner-a');
    expect(await ledger.claim(key, 'second', 'owner-b')).toBe('claimed');
    await expect(ledger.complete(key, 'stale', 'owner-a')).rejects.toThrow(/owned/);
    await expect(ledger.release(key, 'owner-a')).rejects.toThrow(/owned/);
    expect(await ledger.claim(key, 'third', 'owner-c')).toBe('stalled');
    await ledger.complete(key, 'current', 'owner-b');
  });

  it('refuses an empty owner and keeps an applied claim unreleasable', async () => {
    const ledger = new InMemoryEffectLedger();
    const key = { runId: 'owner-applied', stageKey: 'build', effectKey: 'build' };
    await expect(ledger.claim(key, 'attempt', '')).rejects.toThrow(/owner is required/);
    expect(await ledger.claim(key, 'attempt', 'owner-a')).toBe('claimed');
    await ledger.complete(key, 'applied', 'owner-a');
    await ledger.release(key, 'owner-a');
    expect(await ledger.claim(key, 'probe', 'owner-b')).toBe('already-applied');
  });

  it('does not execute a new stage on redelivery after the run is terminal', async () => {
    let invocations = 0;
    const runs = new InMemoryRunStore();
    await runs.start('run-1');
    await runs.finish('run-1', 'failed');
    const sink = new InMemoryEventSink();
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: sink,
      handlers: { build: { run: () => { invocations++; return Promise.resolve({ detail: 'applied' }); } } },
      effects: new InMemoryEffectLedger(),
      runs,
      resolveProvenance: NO_PROVENANCE,
    });

    await expect(executor.execute(request)).rejects.toThrow(/cannot start/i);
    expect(invocations).toBe(0);
    expect(sink.types()).not.toContain('run.started');
    expect(runs.runs.get('run-1')?.status).toBe('failed');
  });

  it('applies the effect once when the same job is delivered twice', async () => {
    let effects = 0;
    const { executor, sink } = build(
      {
        run: () => {
          effects += 1;
          return Promise.resolve({ detail: 'applied' });
        },
      },
      new InMemoryEffectLedger(),
    );

    await executor.execute(request);
    await expect(executor.execute(request)).rejects.toThrow(/cannot start/i);

    expect(effects).toBe(1);
    expect(sink.types()).not.toContain('stage.idempotent_replay');
  });

  it('does not retry an effect after the run has already reached a failed verdict', async () => {
    let attempts = 0;
    const { executor } = build(
      {
        retrySafe: true,
        run: () => {
          attempts += 1;
          return attempts === 1 ? Promise.reject(new Error('boom')) : Promise.resolve({ detail: 'ok' });
        },
      },
      new InMemoryEffectLedger(),
    );
    // Both the trusted handler and the request opt in; the terminal verdict still prevents redelivery.
    const retrySafe: RunRequest = {
      ...request,
      stages: [{ key: 'build', action: 'sandbox_exec', resource: 'repo', retrySafe: true }],
    };

    const first = await executor.execute(retrySafe);
    await expect(executor.execute(retrySafe)).rejects.toThrow(/cannot start/i);

    expect(first.status).toBe('failed');
    expect(attempts).toBe(1);
  });

  it('does not trust a request that marks an unsafe handler as retry-safe', async () => {
    const ledger = new InMemoryEffectLedger();
    const storedRuns = new InMemoryRunStore();
    let notifyFinishing!: () => void;
    let continueFinishing!: () => void;
    const finishing = new Promise<void>((resolve) => { notifyFinishing = resolve; });
    const continuation = new Promise<void>((resolve) => { continueFinishing = resolve; });
    let finishCount = 0;
    let effects = 0;
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: new InMemoryEventSink(),
      effects: ledger,
      runs: {
        start: (runId, attempt) => storedRuns.start(runId, attempt),
        cancelRequested: (runId) => storedRuns.cancelRequested(runId),
        finish: async (runId, status, reason) => {
          if (finishCount++ === 0) {
            notifyFinishing();
            await continuation;
          }
          await storedRuns.finish(runId, status, reason);
        },
      },
      handlers: { build: { run: () => {
        effects += 1; // a side effect may have happened before the error
        return effects === 1 ? Promise.reject(new Error('outcome unknown')) : Promise.resolve({ detail: 'applied again' });
      } } },
      resolveProvenance: NO_PROVENANCE,
    });
    const claimedSafe: RunRequest = {
      ...request,
      stages: [{ key: 'build', action: 'sandbox_exec', resource: 'repo', retrySafe: true }],
    };

    const first = executor.execute(claimedSafe).catch((error: unknown) => error);
    await finishing;
    const duplicate = await executor.execute(claimedSafe);
    continueFinishing();
    await first;
    expect(effects).toBe(1);
    expect(duplicate.status).toBe('unresolved');
  });

  it('refuses to re-apply a claim that never completed, and says so', async () => {
    const ledger = new InMemoryEffectLedger();
    await ledger.claim({ runId: 'run-1', stageKey: 'build', effectKey: 'build' }, 'sandbox_exec', 'fixture-owner');
    let effects = 0;
    const { executor, sink } = build(
      {
        run: () => {
          effects += 1;
          return Promise.resolve({ detail: 'applied' });
        },
      },
      ledger,
    );

    const result = await executor.execute(request);

    expect(effects).toBe(0);
    // The run is unresolved, not failed: whether the earlier attempt applied the effect is unknown.
    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.status).toBe('unresolved');
    expect(sink.types()).toContain('stage.effect_stalled');
  });

  it('does not close a possibly live owner when the stalled-effect event cannot be recorded', async () => {
    const ledger = new InMemoryEffectLedger();
    await ledger.claim({ runId: 'run-1', stageKey: 'build', effectKey: 'build' }, 'sandbox_exec', 'fixture-owner');
    const runs = new InMemoryRunStore();
    const sink: EventSink = {
      append: (input) => input.type === 'stage.effect_stalled'
        ? Promise.reject(new Error('audit unavailable'))
        : Promise.resolve({ seq: 1, hash: 'h' }),
    };
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: sink,
      handlers: { build: { run: () => Promise.resolve({ detail: 'must not run' }) } },
      effects: ledger,
      runs,
      resolveProvenance: NO_PROVENANCE,
    });

    await expect(executor.execute(request)).rejects.toThrow('audit unavailable');
    expect(runs.runs.get(request.runId)?.status).toBe('running');
  });

  /**
   * F1, in the tier that runs without services. The order that matters: the body succeeds, the effect
   * is completed, and only then can the success event fail to persist. That failure must not release
   * the applied claim, or the next delivery runs the body a second time.
   */
  it('does not re-apply the effect when the success event cannot be written (F1)', async () => {
    let invocations = 0;
    const sink: EventSink = {
      append: (input) =>
        input.type === 'stage.succeeded'
          ? Promise.reject(new Error('audit unavailable'))
          : Promise.resolve({ seq: 1, hash: 'h' }),
    };
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: sink,
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers: {
        build: {
          run: () => {
            invocations += 1;
            return Promise.resolve({ detail: 'applied' });
          },
        },
      },
      resolveProvenance: NO_PROVENANCE,
    });

    const first = await executor.execute(request);

    // The effect was applied and only its record failed: unresolved, not failed.
    expect(first.stages[0]?.status).toBe('unresolved');

    // The redelivery must not run the body again — the applied record survived the failed write.
    await expect(executor.execute(request)).rejects.toThrow(/cannot start/i);

    expect(invocations).toBe(1);
  });
});

/**
 * The operator's override, in the tier that runs without services. The Postgres suite proves the
 * concurrency; here the decision table and the retained record are pinned, so the two implementations
 * cannot drift apart.
 */
describe('in-memory claim resolution', () => {
  const key = { runId: 'run-resolve', stageKey: 'build', effectKey: 'build' };
  const evidence = { reference: 'OPS-1', detail: 'checked the provider console' };

  it('records an applied confirmation and keeps the claim unreleasable', async () => {
    const ledger = new InMemoryEffectLedger();
    expect(await ledger.claim(key, 'first', 'owner-a')).toBe('claimed');

    expect(await ledger.resolveClaim(key, 'applied', evidence, 'operator')).toMatchObject({
      runId: key.runId,
      outcome: 'applied',
      result: 'applied',
      actor: 'operator',
    });
    expect(await ledger.claim(key, 'redelivery', 'owner-b')).toBe('already-applied');
    expect(await ledger.resolveClaim(key, 'applied', evidence, 'operator')).toMatchObject({
      result: 'already-applied',
    });
    // An applied claim is still not releasable, resolution or not.
    await ledger.release(key, 'owner-a');
    expect(await ledger.claim(key, 'probe', 'owner-c')).toBe('already-applied');
    expect((await ledger.listClaimResolutions(key)).map((entry) => entry.result)).toEqual([
      'already-applied',
      'applied',
    ]);
  });

  it('re-arms on a not-applied confirmation, and the stale owner cannot touch the replacement', async () => {
    const ledger = new InMemoryEffectLedger();
    expect(await ledger.claim(key, 'first', 'owner-a')).toBe('claimed');

    expect(await ledger.resolveClaim(key, 'not-applied', evidence, 'operator')).toMatchObject({
      outcome: 'not-applied',
      result: 'rearmed',
    });
    expect(await ledger.claim(key, 'retry', 'owner-b')).toBe('claimed');
    await expect(ledger.complete(key, 'stale', 'owner-a')).rejects.toThrow(/owned/);
    await expect(ledger.release(key, 'owner-a')).rejects.toThrow(/owned/);
    expect(await ledger.claim(key, 'third', 'owner-c')).toBe('stalled');
    expect((await ledger.listClaimResolutions(key)).map((entry) => entry.result)).toEqual(['rearmed']);
  });

  it('never removes an applied claim, whatever is attested, and refuses a missing one', async () => {
    const ledger = new InMemoryEffectLedger();
    expect(await ledger.resolveClaim(key, 'not-applied', evidence, 'operator')).toBeNull();

    expect(await ledger.claim(key, 'first', 'owner-a')).toBe('claimed');
    await ledger.complete(key, 'applied', 'owner-a');
    expect(await ledger.resolveClaim(key, 'not-applied', evidence, 'operator')).toMatchObject({
      outcome: 'not-applied',
      result: 'already-applied',
    });
    expect(await ledger.claim(key, 'probe', 'owner-b')).toBe('already-applied');
  });

  it('refuses a resolution with no evidence, no actor, or an unknown outcome', async () => {
    const ledger = new InMemoryEffectLedger();
    expect(await ledger.claim(key, 'first', 'owner-a')).toBe('claimed');

    await expect(ledger.resolveClaim(key, 'applied', { reference: '  ' }, 'operator')).rejects.toThrow(
      /must name a reference/,
    );
    await expect(ledger.resolveClaim(key, 'applied', evidence, '')).rejects.toThrow(
      /actor is required/,
    );
    await expect(
      ledger.resolveClaim(key, 'unknown' as unknown as 'applied', evidence, 'operator'),
    ).rejects.toThrow(/unknown outcome/);
    // Nothing was resolved, so the claim is still exactly where it was.
    expect(await ledger.claim(key, 'probe', 'owner-b')).toBe('stalled');
  });
});
