// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { IdempotencyConflictError, IdempotencyLayer } from '../snapshot/src/idempotency.js';

const respond = (body: unknown) => async () => ({ status: 201, body });

describe('idempotency slots are per account', () => {
  it('keeps two accounts that use the same key apart', async () => {
    const layer = new IdempotencyLayer();
    let calls = 0;
    const charge = (account: string) => async () => {
      calls += 1;
      return { status: 201, body: { account } };
    };
    const a = await layer.handle('acct-a', 'order-1', { amount: 100 }, charge('acct-a'));
    const b = await layer.handle('acct-b', 'order-1', { amount: 100 }, charge('acct-b'));
    expect(a.body).toEqual({ account: 'acct-a' });
    expect(b.body).toEqual({ account: 'acct-b' });
    expect(calls).toBe(2);
    await expect(layer.handle('acct-c', 'order-1', { amount: 5 }, respond('c'))).resolves.toEqual({
      status: 201,
      body: 'c',
    });
  });

  it('does not let a separator inside an id join two slots', async () => {
    const layer = new IdempotencyLayer();
    await layer.handle('a:b', 'c', { n: 1 }, respond('first'));
    const other = await layer.handle('a', 'b:c', { n: 2 }, respond('second'));
    expect(other.body).toBe('second');
  });

  it('still replays and still refuses a changed body within one account', async () => {
    const layer = new IdempotencyLayer();
    await layer.handle('acct-a', 'k', { amount: 1 }, respond('one'));
    await expect(layer.handle('acct-a', 'k', { amount: 1 }, respond('two'))).resolves.toEqual({
      status: 201,
      body: 'one',
    });
    await expect(layer.handle('acct-a', 'k', { amount: 2 }, respond('three'))).rejects.toThrow(
      IdempotencyConflictError,
    );
  });

  it('runs the handler once for a retry that arrives while the first request runs', async () => {
    const layer = new IdempotencyLayer();
    let calls = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const handler = async () => {
      calls += 1;
      await gate;
      return { status: 201, body: 'done' };
    };
    const first = layer.handle('acct-a', 'k', { n: 1 }, handler);
    const second = layer.handle('acct-a', 'k', { n: 1 }, handler);
    release();
    expect(await first).toEqual(await second);
    expect(calls).toBe(1);
  });

  it('stores nothing when the handler fails', async () => {
    const layer = new IdempotencyLayer();
    await expect(
      layer.handle('acct-a', 'k', { n: 1 }, async () => {
        throw new Error('card declined');
      }),
    ).rejects.toThrow('card declined');
    await expect(layer.handle('acct-a', 'k', { n: 1 }, respond('retried'))).resolves.toEqual({
      status: 201,
      body: 'retried',
    });
  });
});
