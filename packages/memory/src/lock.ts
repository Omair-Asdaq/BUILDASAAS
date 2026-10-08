import { createHash } from 'node:crypto';
import type { Pool } from 'pg';

/**
 * Stable 31-bit advisory-lock key derived from a name. Postgres takes an `int4`, and the repo
 * already uses advisory locks to serialize event-log appends — this reuses the same mechanism so
 * two workers cannot run the same maintenance pass concurrently.
 */
export function advisoryLockKey(name: string): number {
  return createHash('sha256').update(name).digest().readUInt32BE(0) & 0x7fffffff;
}

/**
 * Runs `fn` while holding a Postgres advisory lock. If another session already holds it, `fn` is
 * **skipped** and `{ ran: false }` is returned — a scheduled pass should not queue up behind a
 * slow one, and it should never fail the worker.
 */
export async function withAdvisoryLock<T>(
  pool: Pool,
  key: number,
  fn: () => Promise<T>,
): Promise<{ ran: boolean; result?: T }> {
  const client = await pool.connect();
  try {
    const acquired = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [key]);
    if (acquired.rows[0]?.locked !== true) {
      return { ran: false };
    }
    try {
      return { ran: true, result: await fn() };
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [key]);
    }
  } finally {
    client.release();
  }
}
