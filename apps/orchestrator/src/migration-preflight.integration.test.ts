import { randomUUID } from 'node:crypto';
import { createPool } from '@buildasaas/memory';
import { describe, expect, it } from 'vitest';

import { bootstrapOrchestrator } from './main.js';

// verify-db:requires BUILDASAAS_MIGRATION_BOUNDARY_FIXTURE=1
const enabled = process.env.BUILDASAAS_MIGRATION_BOUNDARY_FIXTURE === '1';
const databaseUrl = process.env.DATABASE_URL ?? '';

describe.skipIf(!enabled)('orchestrator migration preflight on isolated PostgreSQL', () => {
  it('refuses an unguarded existing effect table before connecting Redis or a model', async () => {
    const target = new URL(databaseUrl);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('migration preflight requires the dedicated loopback PostgreSQL fixture');
    }
    const schema = `audit_${randomUUID().replaceAll('-', '')}`;
    const pool = createPool(databaseUrl);
    let created = false;
    try {
      await pool.query(`CREATE SCHEMA ${schema}`);
      created = true;
      await pool.query(`CREATE TABLE ${schema}.stage_effect (run_id text)`);
      target.searchParams.set('options', `-csearch_path=${schema}`);
      await expect(bootstrapOrchestrator({ DATABASE_URL: target.toString(), REDIS_URL: 'redis://127.0.0.1:1',
        MODEL_API_KEY: 'isolated-fixture-not-a-secret', MODEL_BASE_URL: 'https://example.invalid',
        MODEL_NAME: 'deepseek/deepseek-v4.1-flash' })).rejects.toThrow(/requires incompatible workers to be drained/);
      const objects = await pool.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2',
        [schema, 'schema_migrations']);
      expect(objects.rows[0]?.count).toBe(0);
    } finally {
      if (created) await pool.query(`DROP SCHEMA ${schema} CASCADE`);
      await pool.end();
    }
  }, 20_000);
});
