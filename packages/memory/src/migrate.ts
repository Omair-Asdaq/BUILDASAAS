import type { Pool } from 'pg';

import { MIGRATIONS } from './migrations.js';

/** Advisory lock so concurrent runners apply each migration exactly once. */
const MIGRATION_LOCK_KEY = 0x6d696700 & 0x7fffffff;
const EFFECT_GUARD_MIGRATION = '0021_stage_effect_epoch_guard';

export interface MigrationOptions {
  /** Operator attests incompatible writers have stopped before installing the effect guard. */
  effectEpochDrainAcknowledged?: boolean;
}

/** Applies every not-yet-applied migration in order; returns the ids it applied. */
export async function runMigrations(pool: Pool, options: MigrationOptions = {}): Promise<string[]> {
  const client = await pool.connect();
  try {
    // The advisory lock is waited for without `lock_timeout`: the orchestrator and the worker both
    // migrate at boot, and the second must wait its turn rather than crash while the first runs a
    // long migration. `statement_timeout` still bounds that wait (and any single runaway statement),
    // so a stuck runner cannot hang this one forever. Only after the lock is held does a short
    // `lock_timeout` apply, to the DDL's own table locks.
    await client.query("SET statement_timeout = '600s'");
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    await client.query("SET lock_timeout = '10s'");
    // Check before any migration DDL: installing 0021 rejects old ledger writers, and all service
    // bootstraps can migrate before the worker's queue drain check. A fresh database has no effect
    // table; existing installations require an operator attestation, not a claim of automatic fencing.
    const tables = await client.query<{ effects: string | null; migrations: string | null }>(
      "SELECT to_regclass('stage_effect')::text AS effects, to_regclass('schema_migrations')::text AS migrations",
    );
    if (tables.rows[0]?.effects != null) {
      const applied = tables.rows[0].migrations == null ? false :
        (await client.query('SELECT 1 FROM schema_migrations WHERE id = $1', [EFFECT_GUARD_MIGRATION])).rowCount === 1;
      if (!applied && options.effectEpochDrainAcknowledged !== true) {
        throw new Error('migration 0021 requires incompatible workers to be drained; set MIGRATION_EFFECT_EPOCH_DRAINED=1 only after confirming this');
      }
    }
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );

    const applied: string[] = [];
    for (const migration of MIGRATIONS) {
      const existing = await client.query('SELECT 1 FROM schema_migrations WHERE id = $1', [
        migration.id,
      ]);
      if (existing.rowCount !== null && existing.rowCount > 0) {
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [migration.id]);
        await client.query('COMMIT');
        applied.push(migration.id);
      } catch (error) {
        // A failed rollback must not mask the original cause: swallow only the rollback's own error.
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      }
    }
    return applied;
  } finally {
    // Do not return a connection with a possibly retained session lock or changed timeouts to the
    // pool. Still attempt every cleanup and preserve the original migration outcome/error.
    let cleanupFailed = false;
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => { cleanupFailed = true; });
    await client.query('RESET lock_timeout').catch(() => { cleanupFailed = true; });
    await client.query('RESET statement_timeout').catch(() => { cleanupFailed = true; });
    client.release(cleanupFailed ? new Error('migration session cleanup failed') : undefined);
  }
}
