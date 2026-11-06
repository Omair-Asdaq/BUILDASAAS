import { createPool, PostgresRunStore } from '@buildasaas/memory';
import { Tracer } from '@buildasaas/observability';
import { InMemoryEffectLedger, InMemoryEventSink, NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import { describe, expect, it } from 'vitest';

import { buildProcessor } from './index.js';

// verify-db:requires BUILDASAAS_DUPLICATE_STAGE_FIXTURE=1
const url = process.env.DATABASE_URL ?? '';
const enabled = process.env.BUILDASAAS_DUPLICATE_STAGE_FIXTURE === '1';

describe.skipIf(!enabled)('duplicate stages with isolated PostgreSQL', () => {
  it('rejects a delivery before changing the named run', async () => {
    const target = new URL(url);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('duplicate-stage test requires the dedicated loopback PostgreSQL fixture');
    }
    const pool = createPool(url);
    const client = await pool.connect();
    try {
      await client.query('CREATE TEMP TABLE run (id text PRIMARY KEY, status text)');
      await client.query("INSERT INTO run VALUES ('fixture', 'pending')");
      const runs = new PostgresRunStore(client as unknown as ConstructorParameters<typeof PostgresRunStore>[0]);
      const events = new InMemoryEventSink();
      let calls = 0;
      const executor = new RunExecutor({ tracer: new Tracer(), runs, eventLog: events,
        policy: { authorize: () => ({ result: 'allow', reason: 'fixture', at: 'now' }) },
        effects: new InMemoryEffectLedger(), resolveProvenance: NO_PROVENANCE,
        handlers: { work: { run: () => { calls += 1; return Promise.resolve({ detail: 'fixture' }); } } },
      });
      const stage = { key: 'work', action: 'read', resource: 'fixture' };
      await expect(buildProcessor(executor)({ runId: 'fixture', request: {
        runId: 'fixture', actor: 'fixture', kind: 'build', stages: [stage, stage],
      } })).rejects.toThrow(/duplicate stage key/);
      const rows = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', ['fixture']);
      expect(rows.rows[0]?.status).toBe('pending');
      expect(calls).toBe(0);
      expect(events.types()).toEqual([]);
    } finally {
      client.release();
      await pool.end();
    }
  }, 20_000);
});
