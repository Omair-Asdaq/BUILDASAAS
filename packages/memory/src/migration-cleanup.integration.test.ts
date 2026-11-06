import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import { runMigrations } from './migrate.js';
import { MIGRATIONS } from './migrations.js';
import { createPool } from './pool.js';

// verify-db:requires BUILDASAAS_MIGRATION_CLEANUP_FIXTURE=1
const enabled = process.env.BUILDASAAS_MIGRATION_CLEANUP_FIXTURE === '1';
const databaseUrl = process.env.DATABASE_URL ?? '';
const lockKey = 0x6d696700 & 0x7fffffff;

describe.skipIf(!enabled)('migration session cleanup with isolated PostgreSQL', () => {
  it('discards a client whose unlock failed and releases its session lock', async () => {
    const target = new URL(databaseUrl);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('migration cleanup requires the dedicated loopback PostgreSQL fixture');
    }
    const pool = createPool(databaseUrl);
    const first = await pool.connect();
    let released = false;
    try {
      await first.query('CREATE TEMP TABLE schema_migrations (id text PRIMARY KEY)');
      await first.query('SET search_path TO pg_temp');
      for (const migration of MIGRATIONS) {
        await first.query('INSERT INTO schema_migrations (id) VALUES ($1)', [migration.id]);
      }
      const firstPid = (await first.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      const fixturePool = { connect: () => Promise.resolve({
        query: (sql: string, params?: unknown[]) => {
          if (sql === 'SELECT pg_advisory_unlock($1)') return Promise.reject(new Error('injected unlock failure'));
          return first.query(sql, params);
        },
        release: (error?: Error) => { released = true; first.release(error); },
      }) } as unknown as Pool;
      expect(await runMigrations(fixturePool)).toEqual([]);
      expect(released).toBe(true);
      const second = await pool.connect();
      let lockHeld = false;
      try {
        const secondPid = (await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
        expect(secondPid).not.toBe(firstPid);
        let acquired = false;
        for (let i = 0; i < 100 && !acquired; i += 1) {
          acquired = (await second.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [lockKey])).rows[0]?.ok === true;
          lockHeld = acquired;
          if (!acquired) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(acquired).toBe(true);
        await second.query('SELECT pg_advisory_unlock($1)', [lockKey]);
        lockHeld = false;
      } finally {
        second.release(lockHeld);
      }
    } finally {
      if (!released) first.release(true);
      await pool.end();
    }
  }, 20_000);
});
