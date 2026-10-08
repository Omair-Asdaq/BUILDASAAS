import { InMemoryEventSink } from '@buildasaas/runtime';
import { describe, expect, it } from 'vitest';

import { eventLogAlertSink } from './index.js';

describe('eventLogAlertSink', () => {
  it('records a fired alert as a durable event', async () => {
    const sink = new InMemoryEventSink();

    await eventLogAlertSink(sink).raise({
      rule: 'span.error',
      severity: 'critical',
      message: 'span.error',
      runId: 'run-1',
    });

    expect(sink.types()).toEqual(['alert.raised']);
    expect(sink.events[0]?.payload).toMatchObject({ rule: 'span.error', runId: 'run-1' });
  });
});
