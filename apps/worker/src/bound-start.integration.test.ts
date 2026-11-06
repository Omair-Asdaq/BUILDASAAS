import { createPool, PostgresRunStore } from '@buildasaas/memory';
import { describe, expect, it } from 'vitest';

// verify-db:requires BUILDASAAS_BOUND_START_FIXTURE=1
const url = process.env.DATABASE_URL ?? '';
const enabled = process.env.BUILDASAAS_BOUND_START_FIXTURE === '1';

describe.skipIf(!enabled)('bound run start with isolated PostgreSQL', () => {
  it('matches JSONB and queue atomically, retains identity, and refuses unsafe rows', async () => {
    const target = new URL(url);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('bound-start test requires the dedicated loopback PostgreSQL fixture');
    }
    const pool = createPool(url);
    const client = await pool.connect();
    try {
      await client.query(`CREATE TEMP TABLE run (
        id text PRIMARY KEY, kind text, actor text, product_id text, status text,
        dispatch_request jsonb, dispatch_options jsonb, dispatch_queue text, dispatch_fingerprint text,
        dispatch_attempted_at timestamptz, attempt integer, started_at timestamptz,
        cancel_requested_at timestamptz
      )`);
      const store = new PostgresRunStore(client as unknown as ConstructorParameters<typeof PostgresRunStore>[0]);
      const request = { runId: 'bound', actor: 'operator', kind: 'build', params: { longer: 1, a: 2 } };
      await store.requestNew({ runId: request.runId, kind: request.kind, actor: request.actor,
        dispatchRequest: request, dispatchQueue: 'queue-a' });
      expect(await store.startBound('bound', 'queue-a', { ...request, actor: 'altered' })).toBe(false);
      expect(await store.startBound('bound', 'queue-b', request)).toBe(false);
      let row = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', ['bound']);
      expect(row.rows[0]?.status).toBe('pending');
      const reordered = { kind: 'build', actor: 'operator', params: { a: 2, longer: 1 }, runId: 'bound' };
      expect(await store.startBound('bound', 'queue-a', reordered, 1)).toBe(true);
      expect(await store.startBound('bound', 'queue-a', request, 2)).toBe(true);
      expect(await store.startBound('bound', 'queue-a', { ...request, kind: 'altered' })).toBe(false);
      const running = await client.query<{ status: string; attempt: number; dispatch_request: unknown }>(
        'SELECT status, attempt, dispatch_request FROM run WHERE id = $1', ['bound']);
      expect(running.rows[0]).toMatchObject({ status: 'running', attempt: 2, dispatch_request: request });
      await client.query("UPDATE run SET status = 'succeeded' WHERE id = 'bound'");
      expect(await store.startBound('bound', 'queue-a', request)).toBe(false);
      await client.query("INSERT INTO run (id, status, dispatch_queue) VALUES ('legacy', 'running', 'queue-a')");
      expect(await store.startBound('legacy', 'queue-a', { runId: 'legacy' })).toBe(false);
      await store.requestNew({ runId: 'cancelled', kind: 'build', actor: 'operator',
        dispatchRequest: { runId: 'cancelled' }, dispatchQueue: 'queue-a' });
      await client.query("UPDATE run SET cancel_requested_at = now() WHERE id = 'cancelled'");
      expect(await store.startBound('cancelled', 'queue-a', { runId: 'cancelled' })).toBe(false);
      row = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', ['cancelled']);
      expect(row.rows[0]?.status).toBe('pending');
      expect(await store.startBound('missing', 'queue-a', { runId: 'missing' })).toBe(false);
    } finally {
      client.release();
      await pool.end();
    }
  }, 20_000);
});
