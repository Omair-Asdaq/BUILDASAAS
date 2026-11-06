import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { runMigrations } from './migrate.js';

function fixture(failingCleanup?: string, failPreflight = false) {
  const release = vi.fn();
  const query = vi.fn((sql: string) => {
    if (sql === failingCleanup) return Promise.reject(new Error('cleanup failed'));
    if (sql.includes('to_regclass')) {
      if (failPreflight) return Promise.reject(new Error('preflight failed'));
      return Promise.resolve({ rows: [{ effects: null, migrations: null }], rowCount: 1 });
    }
    if (sql.startsWith('SELECT 1 FROM schema_migrations')) return Promise.resolve({ rows: [{}], rowCount: 1 });
    return Promise.resolve({ rows: [], rowCount: 0 });
  });
  const pool = { connect: () => Promise.resolve({ query, release }) } as unknown as Pool;
  return { pool, query, release };
}

describe('migration connection cleanup', () => {
  it('returns a clean connection to the pool', async () => {
    const { pool, release } = fixture();
    await expect(runMigrations(pool)).resolves.toEqual([]);
    expect(release).toHaveBeenCalledWith(undefined);
  });

  it.each(['SELECT pg_advisory_unlock($1)', 'RESET lock_timeout', 'RESET statement_timeout'])(
    'discards the pooled connection when %s fails', async (failingCleanup) => {
      const { pool, query, release } = fixture(failingCleanup);
      await expect(runMigrations(pool)).resolves.toEqual([]);
      expect(query).toHaveBeenCalledWith('RESET statement_timeout');
      expect(release).toHaveBeenCalledWith(expect.any(Error));
    },
  );

  it('preserves a migration error while discarding a connection with failed cleanup', async () => {
    const { pool, release } = fixture('SELECT pg_advisory_unlock($1)', true);
    await expect(runMigrations(pool)).rejects.toThrow('preflight failed');
    expect(release).toHaveBeenCalledWith(expect.any(Error));
  });
});
