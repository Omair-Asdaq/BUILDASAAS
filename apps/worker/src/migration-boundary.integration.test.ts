import { randomUUID } from 'node:crypto';

import { createPool, MIGRATIONS, runMigrations } from '@buildasaas/memory';
import { describe, expect, it } from 'vitest';

import { bootstrapWorker } from './main.js';

// verify-db:requires BUILDASAAS_MIGRATION_BOUNDARY_FIXTURE=1
const fixtureUrl = process.env.DATABASE_URL ?? '';
const enabled = process.env.BUILDASAAS_MIGRATION_BOUNDARY_FIXTURE === '1';

describe.skipIf(!enabled)('effect epoch migration on isolated PostgreSQL', () => {
  it('refuses worker bootstrap before reaching Redis when an existing effect table is unguarded', async () => {
    const target = new URL(fixtureUrl);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('migration boundary test requires the dedicated loopback PostgreSQL fixture');
    }
    const schema = `audit_${randomUUID().replaceAll('-', '')}`;
    const pool = createPool(fixtureUrl);
    let created = false;
    try {
      await pool.query(`CREATE SCHEMA ${schema}`);
      created = true;
      await pool.query(`CREATE TABLE ${schema}.stage_effect (run_id text)`);
      target.searchParams.set('options', `-csearch_path=${schema}`);
      await expect(bootstrapWorker({ DATABASE_URL: target.toString(), REDIS_URL: 'redis://127.0.0.1:1',
        POLICY_ALLOWED_ACTIONS: 'read' }, { queueName: `fixture-${randomUUID()}`, handlers: {} }))
        .rejects.toThrow(/requires incompatible workers to be drained/);
      const objects = await pool.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2',
        [schema, 'schema_migrations']);
      expect(objects.rows[0]?.count).toBe(0);
    } finally {
      if (created) await pool.query(`DROP SCHEMA ${schema} CASCADE`);
      await pool.end();
    }
  }, 20_000);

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
        await expect(runMigrations(fixturePool)).rejects.toThrow(/requires incompatible workers to be drained/);
        expect((await client.query('SELECT 1 FROM schema_migrations WHERE id = $1', ['0021_stage_effect_epoch_guard'])).rowCount).toBe(0);
        await client.query("UPDATE stage_effect SET detail = 'still-old' WHERE run_id = 'fixture'");
        expect(await runMigrations(fixturePool, { effectEpochDrainAcknowledged: true })).toEqual(['0021_stage_effect_epoch_guard']);
        await client.query('SAVEPOINT audit_old_writer');
        await expect(client.query("UPDATE stage_effect SET detail = 'after' WHERE run_id = 'fixture'"))
          .rejects.toThrow(/stage_effect UPDATE refused/);
        await client.query('ROLLBACK TO SAVEPOINT audit_old_writer');
        expect((await client.query<{ detail: string }>('SELECT detail FROM stage_effect')).rows[0]?.detail).toBe('still-old');
        // Once recorded, subsequent services do not need the attestation again.
        expect(await runMigrations(fixturePool)).toEqual([]);
        // A schema without an effect table passes the preflight. Mark migrations as applied so this
        // fixture does not attempt the full pgvector-dependent installation on the retained database.
        const emptySchema = `audit_${randomUUID().replaceAll('-', '')}`;
        await client.query(`CREATE SCHEMA ${emptySchema}`);
        await client.query("SELECT set_config('search_path', $1, true)", [emptySchema]);
        await client.query('CREATE TABLE schema_migrations (id text PRIMARY KEY, applied_at timestamptz DEFAULT now())');
        for (const migration of MIGRATIONS) {
          await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [migration.id]);
        }
        expect(await runMigrations(fixturePool)).toEqual([]);
        const untrackedSchema = `audit_${randomUUID().replaceAll('-', '')}`;
        await client.query(`CREATE SCHEMA ${untrackedSchema}`);
        await client.query("SELECT set_config('search_path', $1, true)", [untrackedSchema]);
        await client.query('CREATE TABLE stage_effect (run_id text)');
        await expect(runMigrations(fixturePool)).rejects.toThrow(/requires incompatible workers to be drained/);
        const migrationTable = await client.query<{ table_name: string | null }>(
          "SELECT to_regclass('schema_migrations')::text AS table_name");
        expect(migrationTable.rows[0]?.table_name).toBeNull();
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    } finally {
      await pool.end();
    }
  }, 20_000);
});
