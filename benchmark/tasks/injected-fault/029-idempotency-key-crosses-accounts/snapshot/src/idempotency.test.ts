import { describe, expect, it } from 'vitest';

import { IdempotencyConflictError, IdempotencyLayer } from './idempotency.js';

describe('IdempotencyLayer', () => {
  it('replays the stored response to a retry with the same body', async () => {
    const layer = new IdempotencyLayer();
    let calls = 0;
    const handler = async () => {
      calls += 1;
      return { status: 201, body: { charge: calls } };
    };
    const first = await layer.handle('acct-1', 'k1', { amount: 100 }, handler);
    const retry = await layer.handle('acct-1', 'k1', { amount: 100 }, handler);
    expect(retry).toEqual(first);
    expect(calls).toBe(1);
  });

  it('refuses a reused key with a different body', async () => {
    const layer = new IdempotencyLayer();
    await layer.handle('acct-1', 'k1', { amount: 100 }, async () => ({ status: 201, body: null }));
    await expect(
      layer.handle('acct-1', 'k1', { amount: 999 }, async () => ({ status: 201, body: null })),
    ).rejects.toThrow(IdempotencyConflictError);
  });
});
