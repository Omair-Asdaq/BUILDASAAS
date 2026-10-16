import type { Pool } from 'pg';

import { MIGRATIONS } from './migrations.js';

/** Advisory lock so concurrent runners apply each migration exactly once. */
const MIGRATION_LOCK_KEY = 0x6d696700 & 0x7fffffff;

/** Applies every not-yet-applied migration in order; returns the ids it applied. */
export async function runMigrations(pool: Pool): Promise<string[]> {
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
    // Likewise the unlock: if the connection already died, its lock is released with it — the unlock
    // error is noise and must not replace whatever the caller is about to see.
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {});
    // The timeouts were set on a pooled connection; reset them so they do not leak to its next user.
    await client.query('RESET lock_timeout').catch(() => {});
    await client.query('RESET statement_timeout').catch(() => {});
    client.release();
  }
}
