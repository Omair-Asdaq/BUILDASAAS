import { randomUUID } from 'node:crypto';

import { createPool, MIGRATIONS, runMigrations } from '@buildasaas/memory';
import { describe, expect, it } from 'vitest';

// verify-db:requires BUILDASAAS_MIGRATION_BOUNDARY_FIXTURE=1
const fixtureUrl = process.env.DATABASE_URL ?? '';
const enabled = process.env.BUILDASAAS_MIGRATION_BOUNDARY_FIXTURE === '1';

describe.skipIf(!enabled)('effect epoch migration on isolated PostgreSQL', () => {
  it('shows an unattested old writer is rejected after the migration is applied', async () => {
    const target = new URL(fixtureUrl);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('migration boundary test requires the dedicated loopback PostgreSQL fixture');
    }
    const pool = createPool(fixtureUrl);
    try {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const schema = `audit_${randomUUID().replaceAll('-', '')}`;
        await client.query(`CREATE SCHEMA ${schema}`);
        await client.query("SELECT set_config('search_path', $1, true)", [schema]);
        await client.query('CREATE TABLE stage_effect (run_id text, detail text)');
        await client.query('CREATE TABLE schema_migrations (id text PRIMARY KEY, applied_at timestamptz DEFAULT now())');
        for (const migration of MIGRATIONS) {
          if (migration.id !== '0021_stage_effect_epoch_guard') {
            await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [migration.id]);
          }
        }
        await client.query("INSERT INTO stage_effect (run_id, detail) VALUES ('fixture', 'before')");
        // Savepoints preserve the migrator's per-migration rollback while the outer transaction
        // ensures this isolated schema and trigger disappear without touching existing fixture data.
        const fixturePool = {
          connect: () => Promise.resolve({
            query: (sql: string, params?: unknown[]) => {
              if (sql === 'BEGIN') return client.query('SAVEPOINT audit_migration');
              if (sql === 'COMMIT') return client.query('RELEASE SAVEPOINT audit_migration');
              if (sql === 'ROLLBACK') return client.query('ROLLBACK TO SAVEPOINT audit_migration');
              return client.query(sql, params);
            },
            release: () => undefined,
          }),
        } as unknown as Parameters<typeof runMigrations>[0];
        expect(await runMigrations(fixturePool)).toEqual(['0021_stage_effect_epoch_guard']);
        await client.query('SAVEPOINT audit_old_writer');
        await expect(client.query("UPDATE stage_effect SET detail = 'after' WHERE run_id = 'fixture'"))
          .rejects.toThrow(/stage_effect UPDATE refused/);
        await client.query('ROLLBACK TO SAVEPOINT audit_old_writer');
        expect((await client.query<{ detail: string }>('SELECT detail FROM stage_effect')).rows[0]?.detail).toBe('before');
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    } finally {
      await pool.end();
    }
  }, 20_000);
});
