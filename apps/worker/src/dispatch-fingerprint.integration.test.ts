import { createPool, PostgresRunStore } from '@buildasaas/memory';
import { describe, expect, it } from 'vitest';

// verify-db:requires BUILDASAAS_DISPATCH_FIXTURE=1
// Only a temporary table is used, and the explicit gate also pins the dedicated audit database.
const fixtureUrl = process.env.DATABASE_URL ?? '';
const enabled = process.env.BUILDASAAS_DISPATCH_FIXTURE === '1';

describe.skipIf(!enabled)('pending dispatch identity in isolated PostgreSQL', () => {
  it('recognizes the same pending request after JSONB reorders its keys', async () => {
    const target = new URL(fixtureUrl);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('dispatch test requires the dedicated loopback PostgreSQL fixture');
    }
    const pool = createPool(fixtureUrl);
    try {
      const client = await pool.connect();
      try {
        await client.query(`CREATE TEMP TABLE run (
          id text PRIMARY KEY, kind text, actor text, product_id text, status text,
          dispatch_request jsonb, dispatch_options jsonb, dispatch_queue text, dispatch_fingerprint text,
          dispatch_attempted_at timestamptz, attempt integer, started_at timestamptz
        )`);
        const store = new PostgresRunStore(client as unknown as ConstructorParameters<typeof PostgresRunStore>[0]);
        const request = { runId: 'fixture-run', actor: 'operator', kind: 'build', productId: 'project-a',
          stages: [{ key: 'work', params: { longer: 'original', a: 'fixture' } }] };
        await store.requestNew({ runId: request.runId, kind: request.kind, actor: request.actor,
          productId: request.productId, dispatchRequest: request, dispatchOptions: {}, dispatchQueue: 'fixture-queue' });
        const result = await client.query<{ dispatch_request: typeof request }>('SELECT dispatch_request FROM run WHERE id = $1', [request.runId]);
        const restored = result.rows[0]?.dispatch_request;
        expect(restored).toBeDefined();
        expect(await store.matchesDispatchRequest(request.runId, restored, 'fixture-queue')).toBe(true);
        expect(await store.matchesDispatchRequest(request.runId, { ...request, actor: 'other' }, 'fixture-queue')).toBe(false);
        expect(await store.matchesDispatchRequest(request.runId, { ...request, stages: [] }, 'fixture-queue')).toBe(false);
        expect(await store.matchesDispatchRequest(request.runId, request, 'other-queue')).toBe(false);
        const changed = { ...request, actor: 'changed' };
        await client.query('UPDATE run SET dispatch_request = $2::jsonb WHERE id = $1', [request.runId, JSON.stringify(changed)]);
        expect(await store.matchesDispatchRequest(request.runId, request, 'fixture-queue')).toBe(false);
        expect(await store.matchesDispatchRequest(request.runId, changed, 'fixture-queue')).toBe(true);
        await client.query('UPDATE run SET dispatch_request = $2::jsonb WHERE id = $1', [request.runId, JSON.stringify(request)]);
        await store.start(request.runId);
        expect(await store.matchesDispatchRequest(request.runId, request, 'fixture-queue')).toBe(true);
      } finally {
        client.release();
      }
    } finally {
      await pool.end();
    }
  }, 20_000);
});
