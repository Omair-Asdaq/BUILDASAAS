import { describe } from 'vitest';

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
