import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPool, PostgresRunStore } from '@buildasaas/memory';

import { createApp } from './app.js';
import { InMemoryControlPlane } from './fakes.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const describeDb = databaseUrl === '' ? describe.skip : describe;
if (databaseUrl === '') process.stderr.write('project scope integration: DATABASE_URL absent (GATED OFF, NOT a pass)\n');

describeDb('project-scoped API with PostgreSQL run reader', () => {
  const pool = createPool(databaseUrl);
  const connect = async () => pool.connect();
  let client: Awaited<ReturnType<typeof connect>>;
  beforeAll(async () => {
    // A temporary table belongs only to this checked-out connection and never changes persistent data.
    client = await connect();
    await client.query(`CREATE TEMP TABLE run (
      id text PRIMARY KEY, kind text NOT NULL, actor text NOT NULL, product_id text, status text NOT NULL,
      attempt int, reason text, requested_at timestamptz NOT NULL, started_at timestamptz,
      finished_at timestamptz, cancel_requested_at timestamptz
    )`);
    await client.query(`INSERT INTO run (id, kind, actor, product_id, status, requested_at) VALUES
      ('owned-old', 'build', 'fixture', 'owned', 'pending', '2026-01-01T00:00:00Z'),
      ('owned-new', 'build', 'fixture', 'owned', 'pending', '2026-01-02T00:00:00Z'),
      ('foreign', 'build', 'fixture', 'foreign', 'pending', '2026-01-03T00:00:00Z'),
      ('legacy', 'build', 'fixture', NULL, 'pending', '2026-01-04T00:00:00Z')`);
  });
  afterAll(async () => { client?.release(); await pool.end(); });

  it('filters real SQL rows before pagination and denies foreign and legacy lookups', async () => {
    const adapter = { query: client.query.bind(client) } as unknown as ConstructorParameters<typeof PostgresRunStore>[0];
    const runs = new PostgresRunStore(adapter);
    const deps = new InMemoryControlPlane().deps();
    deps.runs = runs;
    const token = 'fixture-token-at-least-24-characters';
    const app = createApp(deps, {
      token, operator: 'fixture', operatorRoles: [], projectIds: ['owned'], accessScope: 'project',
      corsOrigin: null, streamPollMs: 100,
    });
    const headers = { Authorization: `Bearer ${token}` };
    const first = await app.request('/api/runs?limit=1', { headers });
    expect((await first.json() as { runs: { runId: string }[] }).runs.map((run) => run.runId)).toEqual(['owned-new']);
    const second = await app.request('/api/runs?limit=1&before=2026-01-02T00%3A00%3A00Z', { headers });
    expect((await second.json() as { runs: { runId: string }[] }).runs.map((run) => run.runId)).toEqual(['owned-old']);
    expect(await runs.list({ projectIds: [] })).toEqual([]);
    for (const id of ['foreign', 'legacy']) {
      expect((await app.request(`/api/runs/${id}`, { headers })).status).toBe(404);
      expect((await app.request(`/api/runs/${id}/cancel`, { method: 'POST', headers })).status).toBe(404);
    }
  });
});
