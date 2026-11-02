import type { Pool } from 'pg';
import { describe } from 'vitest';

import { EFFECT_WRITE_EPOCH, EFFECT_WRITE_EPOCH_SETTING } from './effect-ledger.js';

/**
 * The Postgres DSN for the gated integration suites. Empty means the services are not configured for
 * this run.
 */
export const databaseUrl = process.env.DATABASE_URL ?? '';

/**
 * The gate for the Postgres integration suites.
 *
 * These suites formerly used `describe.skipIf(databaseUrl === '')` — a *silent* skip. Without
 * `DATABASE_URL` they reported zero tests and looked identical to a passing suite in a summary, so
 * "unverified" read as "verified" (methodology M18 — a skip is not a pass). `verify:db` closes that at
 * the command level: it always sets `DATABASE_URL` and fails if any gated file reports no passing
 * test, so a real run always executes these suites.
 *
 * This helper keeps the local behaviour explicit rather than silent. When `DATABASE_URL` is absent the
 * suite is registered under a name that *states* the gate and a one-line notice is written to stderr;
 * the suite is never reported as having passed. When `DATABASE_URL` is set the suite runs normally.
 */
export function describeDb(name: string, body: () => void): void {
  if (databaseUrl === '') {
    process.stderr.write(
      `memory integration: skipping "${name}" — DATABASE_URL is not set (gated off, NOT a pass)\n`,
    );
    describe.skip(`${name} [GATED OFF: DATABASE_URL not set]`, body);
    return;
  }
  describe(name, body);
}

/**
 * Runs one raw `stage_effect` statement as an attested writer.
 *
 * Migration `0021_stage_effect_epoch_guard` refuses any INSERT, UPDATE or DELETE whose session does not
 * attest `buildasaas.effect_epoch`, so a fixture that stands in for a pre-`0019` row has to make the
 * same attestation the production ledger makes, inside the same kind of transaction. This is not a
 * bypass: the trigger is untouched and the statement still runs through it. It lives beside the gate
 * because only the integration suites may write the ledger's table directly — production code has one
 * writer, `PostgresEffectLedger`, and the guard is what keeps it that way.
 */
export async function writeAttested(pool: Pool, sql: string, params: unknown[]): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT set_config($1, $2, true)', [
      EFFECT_WRITE_EPOCH_SETTING,
      EFFECT_WRITE_EPOCH,
    ]);
    await client.query(sql, params);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
