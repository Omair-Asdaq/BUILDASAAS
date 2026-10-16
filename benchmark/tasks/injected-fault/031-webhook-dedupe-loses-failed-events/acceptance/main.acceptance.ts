// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { WebhookProcessor } from '../snapshot/src/webhooks.js';
import type { WebhookEvent } from '../snapshot/src/webhooks.js';

const event: WebhookEvent = { id: 'evt_7', type: 'invoice.paid', payload: { amount: 100 } };

describe('a failed event is retried, never lost', () => {
  it('runs the handler again on the redelivery of an event whose handler failed', async () => {
    let calls = 0;
    const failure = new Error('database unavailable');
    const processor = new WebhookProcessor(async () => {
      calls += 1;
      if (calls === 1) {
        throw failure;
      }
    });
    await expect(processor.receive(event)).rejects.toBe(failure);
    expect(await processor.receive(event)).toBe('processed');
    expect(await processor.receive(event)).toBe('duplicate');
    expect(calls).toBe(2);
  });

  it('makes a concurrent delivery wait, and share the outcome of the running attempt', async () => {
    let calls = 0;
    let finish: (error?: Error) => void = () => undefined;
    const processor = new WebhookProcessor(() => {
      calls += 1;
      return new Promise<void>((resolve, reject) => {
        finish = (error) => (error === undefined ? resolve() : reject(error));
      });
    });

    const first = processor.receive(event);
    const second = processor.receive(event);
    const boom = new Error('timeout');
    finish(boom);
    await expect(first).rejects.toBe(boom);
    await expect(second).rejects.toBe(boom);
    expect(calls).toBe(1);

    const third = processor.receive(event);
    const fourth = processor.receive(event);
    finish();
    expect(await third).toBe('processed');
    expect(await fourth).toBe('duplicate');
    expect(calls).toBe(2);
  });

  it('keeps other events independent of a failure', async () => {
    const processor = new WebhookProcessor(async (incoming) => {
      if (incoming.id === 'bad') {
        throw new Error('bad payload');
      }
    });
    await expect(processor.receive({ id: 'bad', type: 't', payload: null })).rejects.toThrow('bad payload');
    expect(await processor.receive({ id: 'good', type: 't', payload: null })).toBe('processed');
  });
});
