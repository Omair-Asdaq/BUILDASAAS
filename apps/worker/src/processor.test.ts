import { Tracer } from '@buildasaas/observability';
import { InMemoryEffectLedger, InMemoryEventSink, InMemoryRunStore, NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import type { RunRequest } from '@buildasaas/runtime';
import type { WorkflowJobData } from '@buildasaas/workflow';
import { assertType, describe, expect, it } from 'vitest';
import { buildProcessor, queueName } from './index.js';

function makeExecutor(sink: InMemoryEventSink): RunExecutor {
  return new RunExecutor({
    tracer: new Tracer(),
    policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
    eventLog: sink,
    effects: new InMemoryEffectLedger(),
    runs: new InMemoryRunStore(),
    handlers: {},
    resolveProvenance: NO_PROVENANCE,
  });
}

function request(runId: string): RunRequest {
  return { runId, actor: 'worker', kind: 'build', stages: [] };
}

describe('worker', () => {
  it('names the app', () => {
    expect(queueName()).toBe('buildasaas-workflow');
  });

  it('consumes exactly the queued payload shape (M16)', () => {
    const processor = buildProcessor(makeExecutor(new InMemoryEventSink()));
    assertType<(data: WorkflowJobData<RunRequest>) => Promise<void>>(processor);
  });

  it('executes a queued run through the executor', async () => {
    const sink = new InMemoryEventSink();

    await buildProcessor(makeExecutor(sink))({ runId: 'run-w', request: request('run-w') });

    expect(sink.types()).toEqual(['run.started', 'run.finished']);
  });

  it('fails loudly when a job carries no run request', async () => {
    const processor = buildProcessor(makeExecutor(new InMemoryEventSink()));

    await expect(processor({ runId: 'run-x' })).rejects.toThrow(/carries no run request/);
  });

  it('rejects a run whose queue envelope and request identify different runs', async () => {
    const sink = new InMemoryEventSink();
    let hooks = 0;
    const processor = buildProcessor(makeExecutor(sink), {}, {
      beforeRun: () => { hooks += 1; return Promise.resolve(); },
    });

    await expect(processor({ runId: 'envelope-run', request: request('different-run') }))
      .rejects.toThrow(/run id.*mismatch/i);
    expect(hooks).toBe(0);
    expect(sink.types()).toEqual([]);
  });

  it('records the delivery attempt, so a redelivery is not read as a second run (R57)', async () => {
    const sink = new InMemoryEventSink();

    await buildProcessor(makeExecutor(sink))({ runId: 'run-attempt', request: request('run-attempt') }, 'run', 2);

    const started = sink.events.find((event) => event.type === 'run.started');
    const finished = sink.events.find((event) => event.type === 'run.finished');
    expect(started?.payload).toMatchObject({ runId: 'run-attempt', attempt: 2 });
    expect(finished?.payload).toMatchObject({ runId: 'run-attempt', attempt: 2 });
  });

  it('handles a registered named job, which carries no run request (R56)', async () => {
    let ran = 0;
    const processor = buildProcessor(makeExecutor(new InMemoryEventSink()), {
      'runs.reconcile': () => {
        ran += 1;
        return Promise.resolve();
      },
    });

    // The sweep is a scheduled job, not a run: it must not be mistaken for one and must not throw.
    await processor({ runId: 'runs-reconcile', name: 'runs.reconcile' }, 'runs.reconcile');

    expect(ran).toBe(1);
  });
});
