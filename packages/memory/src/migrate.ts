import type { Pool } from 'pg';

import { MIGRATIONS } from './migrations.js';

/** Advisory lock so concurrent runners apply each migration exactly once. */
const MIGRATION_LOCK_KEY = 0x6d696700 & 0x7fffffff;

/** Applies every not-yet-applied migration in order; returns the ids it applied. */
export async function runMigrations(pool: Pool): Promise<string[]> {
  const client = await pool.connect();
  try {
    // Bound the wait before taking the session advisory lock. `pg_advisory_lock` blocks indefinitely,
    // so a stuck concurrent runner would hang this one forever with no output. `lock_timeout` makes a
    // contended lock fail fast; `statement_timeout` is a generous backstop against any single runaway
    // statement. Both are set before acquiring, so the lock wait itself is subject to `lock_timeout`.
    await client.query("SET lock_timeout = '10s'");
    await client.query("SET statement_timeout = '600s'");
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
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
    client.release();
  }
}
