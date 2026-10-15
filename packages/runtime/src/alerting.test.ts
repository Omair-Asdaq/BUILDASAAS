import { Tracer } from '@buildasaas/observability';
import type { Alert, AlertSink } from '@buildasaas/observability';
import { describe, expect, it } from 'vitest';

import { InMemoryEffectLedger, InMemoryEventSink, InMemoryRunStore, NO_PROVENANCE, RunExecutor } from './index.js';
import type { RunRequest, StageHandler } from './index.js';

/**
 * R39/R40: the alert rules had no reader at all — `checkAlerts` returned an array nobody consumed.
 * These pin the wiring: a fired alert reaches the sink, carries the run, and cannot fail the run.
 */
describe('alert raising', () => {
  const request: RunRequest = {
    runId: 'run-alert',
    actor: 'tester',
    kind: 'build',
    stages: [{ key: 'boom', action: 'read', resource: 'repo' }],
  };

  const failingStage: StageHandler = { run: () => Promise.reject(new Error('stage exploded')) };

  function build(alerts?: AlertSink) {
    const sink = new InMemoryEventSink();
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: sink,
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers: { boom: failingStage },
      resolveProvenance: NO_PROVENANCE,
      ...(alerts === undefined ? {} : { alerts }),
    });
    return { executor, sink };
  }

  it('sends a fired alert to the sink, with the run attached', async () => {
    const raised: Alert[] = [];
    const { executor } = build({
      raise: (alert) => {
        raised.push(alert);
        return Promise.resolve();
      },
    });

    await executor.execute(request);

    expect(raised.map((alert) => alert.rule)).toEqual(['span.error']);
    expect(raised[0]?.runId).toBe('run-alert');
  });

  it('does not fail the run when the sink itself fails, and records that it did', async () => {
    const { executor, sink } = build({ raise: () => Promise.reject(new Error('no channel')) });

    const result = await executor.execute(request);

    // Unresolved because the stage failed without declaring itself retry-safe — not because the alert
    // channel did. The point is that the sink's failure did not change the run's verdict.
    expect(result.status).toBe('unresolved');
    expect(sink.types()).toContain('alert.raise_failed');
  });

  it('raises nothing, and does not throw, when no sink is wired', async () => {
    const { executor, sink } = build();

    const result = await executor.execute(request);

    expect(result.status).toBe('unresolved');
    // Assert the exact event list rather than `not.toContain('alert.raised')`: the executor never
    // emits an `alert.raised` event, so that assertion could never fail. This pins that no alert event
    // of any kind was appended when there is no sink.
    expect(sink.types()).toEqual(['run.started', 'stage.unresolved', 'run.finished']);
  });
});
