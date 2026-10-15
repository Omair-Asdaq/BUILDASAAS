import { createHash } from 'node:crypto';
import type { Pool } from 'pg';

/**
 * The two-`int4` advisory-lock key derived from a name. Postgres has two forms: a single `bigint`, or
 * a pair of `int4`s. The single-`int4` form the repo used before only carried 31 usable bits (the sign
 * bit was masked off), so distinct names could collide and two workers could run the same maintenance
 * pass. The two-int form uses the full 64 bits of the digest and keeps both values well inside `int4`.
 */
export type AdvisoryLockKey = readonly [number, number];

export function advisoryLockKey(name: string): AdvisoryLockKey {
  const digest = createHash('sha256').update(name).digest();
  // `readInt32BE` yields a signed 32-bit integer, exactly the domain of a Postgres `int4`.
  return [digest.readInt32BE(0), digest.readInt32BE(4)];
}

/**
 * Runs `fn` while holding a Postgres advisory lock. If another session already holds it, `fn` is
 * **skipped** and `{ ran: false }` is returned — a scheduled pass should not queue up behind a
 * slow one, and it should never fail the worker.
 */
export async function withAdvisoryLock<T>(
  pool: Pool,
  key: AdvisoryLockKey,
  fn: () => Promise<T>,
): Promise<{ ran: boolean; result?: T }> {
  const client = await pool.connect();
  try {
    const acquired = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1, $2) AS locked', [
      key[0],
      key[1],
    ]);
    if (acquired.rows[0]?.locked !== true) {
      return { ran: false };
    }
    try {
      return { ran: true, result: await fn() };
    } finally {
      // Swallow the unlock error: if the connection already died its lock is released with it, and the
      // unlock's failure must not replace the result (or the error) `fn` produced.
      await client.query('SELECT pg_advisory_unlock($1, $2)', [key[0], key[1]]).catch(() => {});
    }
  } finally {
    client.release();
  }
}
