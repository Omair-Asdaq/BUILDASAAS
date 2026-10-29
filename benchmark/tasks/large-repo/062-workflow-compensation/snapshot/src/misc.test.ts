import { describe, expect, it } from 'vitest';
import { handle } from './api/router.js';
import { workflow } from './definition/builder.js';
import { redact } from './io/redaction.js';
import { evaluateAlerts } from './observability/alerts.js';
import { Metrics } from './observability/metrics.js';
import { startBatch } from './runtime/batch.js';
import { delayBefore } from './runtime/retry.js';
import { testService } from './testing/setup.js';

describe('the rest', () => {
  it('doubles the backoff up to its cap', () => {
    const policy = { maxAttempts: 9, initialDelayMs: 100, backoff: 'exponential' as const, maxDelayMs: 500 };
    expect([1, 2, 3, 4, 5, 6].map((attempt) => delayBefore(policy, attempt))).toEqual([0, 100, 200, 400, 500, 500]);
  });

  it('hides secret fields at any depth', () => {
    expect(redact({ user: 'a', password: 'p', nested: [{ apiKey: 'k', ok: 1 }] })).toEqual({
      user: 'a',
      password: '[redacted]',
      nested: [{ apiKey: '[redacted]', ok: 1 }],
    });
  });

  it('raises an alert when too many workflows fail', () => {
    const metrics = new Metrics();
    metrics.increment('workflows.started', 10);
    metrics.increment('workflows.failed', 3);
    expect(evaluateAlerts(metrics)).toEqual([{ rule: 'failure-ratio', value: 0.3, threshold: 0.2 }]);
  });

  it('starts a batch once, however often it is submitted', () => {
    const { service } = testService();
    service.handler('h', () => null);
    service.define(workflow('w').task('a', 'h').build());
    const items = [
      { key: 'a', input: 1 },
      { key: 'b', input: 2 },
      { key: 'a', input: 3 },
    ];
    const first = startBatch(service.engine, 'w', 'batch-1', items);
    const again = startBatch(service.engine, 'w', 'batch-1', items);
    expect(first.started.map((s) => s.instanceId)).toEqual(again.started.map((s) => s.instanceId));
    expect(first.refused).toEqual([{ key: 'a', error: 'key a appears twice in the batch' }]);
    expect(service.store.list()).toHaveLength(2);
  });

  it('serves the API by role, and maps refusals to HTTP statuses', async () => {
    const { service } = testService();
    service.handler('h', () => 'out');
    service.define(workflow('w').task('a', 'h').build());
    const started = await handle(service, { method: 'POST', path: '/workflows/w/instances', role: 'operator', body: { input: 1 } });
    expect(started).toMatchObject({ status: 201, body: { workflow: 'w', status: 'running' } });
    expect(await handle(service, { method: 'POST', path: '/run', role: 'operator' })).toMatchObject({ status: 403 });
    await handle(service, { method: 'POST', path: '/run', role: 'admin' });
    const id = (started.body as { id: string }).id;
    expect(await handle(service, { method: 'GET', path: `/instances/${id}`, role: 'viewer' })).toMatchObject({
      status: 200,
      body: { status: 'completed', output: 'out' },
    });
    expect(await handle(service, { method: 'POST', path: `/instances/${id}/cancel`, role: 'operator' })).toMatchObject({
      status: 409,
      body: { error: { code: 'not_cancellable' } },
    });
  });
});
