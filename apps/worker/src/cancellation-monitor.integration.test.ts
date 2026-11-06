import { createPool, PostgresRunStore } from '@buildasaas/memory';
import { CancellationMonitoringError, RunCancellationSource } from '@buildasaas/runtime';
import { describe, expect, it } from 'vitest';

// verify-db:requires BUILDASAAS_CANCEL_MONITOR_FIXTURE=1
const fixtureUrl = process.env.DATABASE_URL ?? '';
const enabled = process.env.BUILDASAAS_CANCEL_MONITOR_FIXTURE === '1';

describe.skipIf(!enabled)('cancellation monitoring with isolated PostgreSQL', () => {
  it('aborts on a slow read and ignores its eventual result', async () => {
    const target = new URL(fixtureUrl);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('cancellation test requires the dedicated loopback PostgreSQL fixture');
    }
    const pool = createPool(fixtureUrl);
    const client = await pool.connect();
    let slow: Promise<boolean> | undefined;
    let source: RunCancellationSource | undefined;
    try {
      await client.query('CREATE TEMP TABLE run (id text PRIMARY KEY, cancel_requested_at timestamptz)');
      await client.query("INSERT INTO run VALUES ('fixture', now())");
      const store = new PostgresRunStore(client as unknown as ConstructorParameters<typeof PostgresRunStore>[0]);
      source = new RunCancellationSource({ cancelRequested: (id) => {
        slow = client.query('SELECT pg_sleep(6)').then(() => store.cancelRequested(id));
        return slow;
      } }, 'fixture');
      const aborted = new Promise<void>((resolve) => source?.signal.addEventListener('abort', () => resolve(), { once: true }));
      source.start();
      await aborted;
      expect(source.signal.reason).toBeInstanceOf(CancellationMonitoringError);
      expect(source.pollCount()).toBe(1);
      await slow;
      expect(source.signal.reason).toBeInstanceOf(CancellationMonitoringError);
    } finally {
      source?.stop();
      await slow?.catch(() => undefined);
      client.release();
      await pool.end();
    }
  }, 20_000);
});
