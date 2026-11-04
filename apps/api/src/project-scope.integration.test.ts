import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPool, MIGRATIONS, PostgresApprovalStore, PostgresEventLog, PostgresRunStore } from '@buildasaas/memory';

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
      finished_at timestamptz, cancel_requested_at timestamptz, cancel_requested_by text, cancel_reason text
    )`);
    await client.query(`INSERT INTO run (id, kind, actor, product_id, status, requested_at) VALUES
      ('owned-old', 'build', 'fixture', 'owned', 'pending', '2026-01-01T00:00:00Z'),
      ('owned-new', 'build', 'fixture', 'owned', 'pending', '2026-01-02T00:00:00Z'),
      ('foreign', 'build', 'fixture', 'foreign', 'pending', '2026-01-03T00:00:00Z'),
      ('legacy', 'build', 'fixture', NULL, 'pending', '2026-01-04T00:00:00Z')`);
    await client.query(`CREATE TEMP TABLE approval (
      id text PRIMARY KEY, run_id text NOT NULL, stage_id text NOT NULL, gate_key text NOT NULL,
      operations jsonb NOT NULL, required_roles text[] NOT NULL, raised_at timestamptz NOT NULL,
      decided_at timestamptz, outcome text, actor text, role text, rationale text, latency_ms integer
    )`);
    await client.query(`INSERT INTO approval (id, run_id, stage_id, gate_key, operations, required_roles, raised_at)
      SELECT 'foreign-' || n, 'foreign', 'review', 'review', '[]'::jsonb, ARRAY[]::text[],
        now() - (206 - n) * INTERVAL '1 second' FROM generate_series(1, 205) n`);
    await client.query(`INSERT INTO approval (id, run_id, stage_id, gate_key, operations, required_roles, raised_at)
      VALUES ('owned-approval', 'owned-new', 'review', 'review', '[]'::jsonb, ARRAY[]::text[], now())`);
    await client.query(`CREATE TEMP TABLE event_log (
      seq bigserial PRIMARY KEY, actor text, type text, payload jsonb, prev_hash text, hash text, at timestamptz
    )`);
    await client.query('CREATE TEMP TABLE event_log_tip (id int PRIMARY KEY, seq bigint, hash text)');
  });
  afterAll(async () => { client?.release(); await pool.end(); });

  it('filters real SQL rows before pagination and denies foreign and legacy lookups', async () => {
    const adapter = {
      query: client.query.bind(client),
      connect: () => Promise.resolve({ query: client.query.bind(client), release: () => {} }),
    } as unknown as ConstructorParameters<typeof PostgresRunStore>[0];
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

  it('scopes the approval inbox before the SQL limit and repeats the check during the transaction', async () => {
    const adapter = {
      query: client.query.bind(client),
      connect: () => Promise.resolve({ query: client.query.bind(client), release: () => {} }),
    } as unknown as ConstructorParameters<typeof PostgresRunStore>[0];
    const approvals = new PostgresApprovalStore(adapter);
    const deps = new InMemoryControlPlane().deps();
    deps.runs = new PostgresRunStore(adapter);
    deps.approvals = approvals;
    const token = 'fixture-token-at-least-24-characters';
    const app = createApp(deps, {
      token, operator: 'fixture', operatorRoles: [], projectIds: ['owned'], accessScope: 'project',
      corsOrigin: null, streamPollMs: 100,
    });
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const listed = await app.request('/api/approvals', { headers });
    expect((await listed.json() as { approvals: { id: string }[] }).approvals.map((row) => row.id)).toEqual(['owned-approval']);
    const denied = await approvals.decide('foreign-1', { outcome: 'approved', actor: 'fixture', role: null, rationale: '' }, undefined, ['owned']);
    expect(denied).toBeNull();
    expect((await approvals.get('foreign-1'))?.decidedAt).toBeNull();
    const foreign = await app.request('/api/approvals/foreign-1/decision', { method: 'POST', headers, body: '{"outcome":"approved"}' });
    expect(foreign.status).toBe(404);
    const owned = await app.request('/api/approvals/owned-approval/decision', { method: 'POST', headers, body: '{"outcome":"approved"}' });
    expect(owned.status).toBe(200);
    expect((await approvals.get('owned-approval'))?.outcome).toBe('approved');
    const audit = await client.query<{ type: string }>('SELECT type FROM event_log');
    expect(audit.rows.map((row) => row.type)).toEqual(['approval.decided']);
  });

  it('enforces project scope under the row lock when recording cancellation', async () => {
    const adapter = {
      query: client.query.bind(client),
      connect: () => Promise.resolve({ query: client.query.bind(client), release: () => {} }),
    } as unknown as ConstructorParameters<typeof PostgresRunStore>[0];
    const runs = new PostgresRunStore(adapter);
    const audit = (intent: { runId: string }) => ({ actor: 'fixture', type: 'run.cancel_requested', payload: intent });
    expect(await runs.requestCancel('foreign', { actor: 'fixture' }, audit, ['owned'])).toEqual({ outcome: 'missing' });
    expect((await runs.get('foreign'))?.cancelRequestedAt).toBeNull();
    const requested = await runs.requestCancel('owned-old', { actor: 'fixture' }, audit, ['owned']);
    expect(requested.outcome).toBe('requested');
    expect((await runs.get('owned-old'))?.cancelRequestedAt).not.toBeNull();
    const events = await client.query<{ type: string }>("SELECT type FROM event_log WHERE type = 'run.cancel_requested'");
    expect(events.rows).toHaveLength(1);
  });

  it('does not reopen or replace a decided approval when a stale record is written', async () => {
    const adapter = {
      query: client.query.bind(client),
      connect: () => Promise.resolve({ query: client.query.bind(client), release: () => {} }),
    } as unknown as ConstructorParameters<typeof PostgresRunStore>[0];
    const approvals = new PostgresApprovalStore(adapter);
    const stale = await approvals.get('foreign-2');
    if (stale === null) throw new Error('fixture approval missing');
    const decided = await approvals.decide('foreign-2', {
      outcome: 'denied', actor: 'fixture', role: null, rationale: 'not approved',
    }, (record) => ({ actor: 'fixture', type: 'approval.decided', payload: { approvalId: record.id } }));
    expect(decided?.outcome).toBe('denied');
    let error: unknown;
    try { await approvals.record(stale); } catch (caught) { error = caught; }
    expect(await approvals.get('foreign-2')).toMatchObject({ outcome: 'denied', actor: 'fixture' });
    expect(String(error)).toMatch(/already exists/);
    await expect(approvals.record({ ...stale, decidedAt: Date.now(), outcome: 'approved', actor: 'other' }))
      .rejects.toThrow(/already exists/);
    expect(await approvals.get('foreign-2')).toMatchObject({ outcome: 'denied', actor: 'fixture' });
    const audit = await client.query("SELECT 1 FROM event_log WHERE payload->>'approvalId' = $1", ['foreign-2']);
    expect(audit.rowCount).toBe(1);
    const fresh = { ...stale, id: 'fresh-approval', runId: 'owned-new' };
    await approvals.record(fresh);
    await expect(approvals.record(fresh)).rejects.toThrow(/already exists/);
    expect((await approvals.decide('fresh-approval', {
      outcome: 'approved', actor: 'fixture', role: null, rationale: '',
    }))?.outcome).toBe('approved');
  });

  it('filters run event and approval data in SQL against the current project', async () => {
    await client.query(`INSERT INTO run (id, kind, actor, product_id, status, requested_at)
      VALUES ('moving-read', 'build', 'fixture', 'owned', 'pending', now())`);
    await client.query(`INSERT INTO approval (id, run_id, stage_id, gate_key, operations, required_roles, raised_at)
      VALUES ('moving-secret', 'moving-read', 'review', 'review', '[]'::jsonb, ARRAY[]::text[], now())`);
    const adapter = { query: client.query.bind(client),
      connect: () => Promise.resolve({ query: client.query.bind(client), release: () => {} }),
    } as unknown as ConstructorParameters<typeof PostgresRunStore>[0];
    const events = new PostgresEventLog(adapter);
    const approvals = new PostgresApprovalStore(adapter);
    await events.append({ actor: 'fixture', type: 'fixture.event', payload: { runId: 'moving-read', secret: 'fixture' } });
    expect(await events.readByRun('moving-read', undefined, ['owned'])).toHaveLength(1);
    expect(await approvals.listByRun('moving-read', ['owned'])).toHaveLength(1);
    await client.query("UPDATE run SET product_id = 'foreign' WHERE id = 'moving-read'");
    expect(await events.readByRun('moving-read', undefined, ['owned'])).toEqual([]);
    expect(await approvals.listByRun('moving-read', ['owned'])).toEqual([]);
    expect(await events.readByRun('moving-read')).toHaveLength(1);
    expect(await approvals.listByRun('moving-read')).toHaveLength(1);
    const deps = new InMemoryControlPlane().deps();
    deps.runs = new PostgresRunStore(adapter);
    deps.events.readByRunScoped = async (id, projectIds, limit) => {
      await client.query("UPDATE run SET product_id = 'foreign' WHERE id = 'moving-read'");
      return events.readByRunScoped(id, projectIds, limit);
    };
    deps.approvals = approvals;
    const readApprovals = approvals.listByRunScoped.bind(approvals);
    deps.approvals.listByRunScoped = async (id, projectIds) => {
      await client.query("UPDATE run SET product_id = 'foreign' WHERE id = 'moving-read'");
      return readApprovals(id, projectIds);
    };
    const token = 'fixture-token-at-least-24-characters';
    const app = createApp(deps, { token, operator: 'fixture', operatorRoles: [], projectIds: ['owned'],
      accessScope: 'project', corsOrigin: null, streamPollMs: 100 });
    for (const suffix of ['events', 'approvals']) {
      await client.query("UPDATE run SET product_id = 'owned' WHERE id = 'moving-read'");
      const reply = await app.request(`/api/runs/moving-read/${suffix}`, { headers: { Authorization: `Bearer ${token}` } });
      expect(reply.status).toBe(200);
      expect(await reply.json()).toEqual({ [suffix]: [] });
    }
  });

  it('migrates old approval latencies and records waits longer than 25 days', async () => {
    await client.query(`INSERT INTO approval (id, run_id, stage_id, gate_key, operations, required_roles, raised_at, latency_ms)
      VALUES ('long-wait', 'owned-new', 'review', 'review', '[]'::jsonb, ARRAY[]::text[], '2026-01-01T00:00:00Z', NULL),
             ('legacy-latency', 'owned-new', 'review', 'review', '[]'::jsonb, ARRAY[]::text[], '2026-01-01T00:00:00Z', 42)`);
    const migration = MIGRATIONS.find((item) => item.id === '0027_approval_latency_bigint');
    expect(migration).toBeDefined();
    if (migration === undefined) throw new Error('approval latency migration missing');
    await client.query(migration.sql);
    const adapter = {
      query: client.query.bind(client),
      connect: () => Promise.resolve({ query: client.query.bind(client), release: () => {} }),
    } as unknown as ConstructorParameters<typeof PostgresRunStore>[0];
    const approvals = new PostgresApprovalStore(adapter);
    expect((await approvals.get('legacy-latency'))?.latencyMs).toBe(42);
    const decided = await approvals.decide('long-wait', {
      outcome: 'approved', actor: 'fixture', role: null, rationale: '', decidedAt: Date.parse('2026-03-01T00:00:00Z'),
    }, undefined, ['owned']);
    expect(decided?.latencyMs).toBe(5_097_600_000);
    expect((await approvals.get('long-wait'))?.latencyMs).toBe(5_097_600_000);
    await client.query("UPDATE approval SET latency_ms = 9007199254740992 WHERE id = 'legacy-latency'");
    await expect(approvals.get('legacy-latency')).rejects.toThrow(/safe integer range/);
    await client.query(`INSERT INTO approval (id, run_id, stage_id, gate_key, operations, required_roles, raised_at)
      VALUES ('old-api', 'owned-new', 'review', 'review', '[]'::jsonb, ARRAY[]::text[], now() - INTERVAL '40 days')`);
    const deps = new InMemoryControlPlane().deps();
    deps.runs = new PostgresRunStore(adapter);
    deps.approvals = approvals;
    const token = 'fixture-token-at-least-24-characters';
    const app = createApp(deps, { token, operator: 'fixture', operatorRoles: [], projectIds: ['owned'],
      accessScope: 'project', corsOrigin: null, streamPollMs: 100 });
    const response = await app.request('/api/approvals/old-api/decision', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{"outcome":"approved"}',
    });
    expect(response.status).toBe(200);
    const record = await response.json() as { latencyMs: unknown };
    expect(typeof record.latencyMs).toBe('number');
    expect(record.latencyMs).toBeGreaterThan(2_147_483_647);
  });
});
