import { describe, expect, it } from 'vitest';

import { WebhookProcessor } from './webhooks.js';

describe('WebhookProcessor', () => {
  it('processes an event once and reports the redelivery as a duplicate', async () => {
    const handled: string[] = [];
    const processor = new WebhookProcessor(async (event) => {
      handled.push(event.id);
    });
    const event = { id: 'evt_1', type: 'invoice.paid', payload: {} };
    expect(await processor.receive(event)).toBe('processed');
    expect(await processor.receive(event)).toBe('duplicate');
    expect(handled).toEqual(['evt_1']);
  });

  it('processes different events independently', async () => {
    const handled: string[] = [];
    const processor = new WebhookProcessor(async (event) => {
      handled.push(event.id);
    });
    await processor.receive({ id: 'a', type: 't', payload: null });
    await processor.receive({ id: 'b', type: 't', payload: null });
    expect(handled).toEqual(['a', 'b']);
  });
});
