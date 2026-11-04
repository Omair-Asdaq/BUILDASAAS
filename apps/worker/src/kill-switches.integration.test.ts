import { createPool, PostgresKillSwitchStore } from '@buildasaas/memory';
import { PolicyEngine } from '@buildasaas/policy';
import { describe, expect, it } from 'vitest';

import { KillSwitchSnapshot } from './kill-switches.js';

// verify-db:requires BUILDASAAS_KILL_SWITCH_FIXTURE=1
// This test creates only a connection-local temporary table, but still requires explicit opt-in and
// the dedicated local audit fixture. It must never target an arbitrary configured database.
const fixtureUrl = process.env.DATABASE_URL ?? '';
const enabled = process.env.BUILDASAAS_KILL_SWITCH_FIXTURE === '1';

describe.skipIf(!enabled)('kill-switch snapshot with isolated PostgreSQL', () => {
  it('fails closed on a slow database read and recovers only after a fresh read', async () => {
    const target = new URL(fixtureUrl);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('kill-switch test requires the dedicated loopback PostgreSQL fixture');
    }
    const pool = createPool(fixtureUrl);
    try {
      const client = await pool.connect();
      try {
        await client.query('CREATE TEMP TABLE kill_switch (id text, scope text, scope_ref text, enabled boolean, reason text, at timestamptz)');
        const store = new PostgresKillSwitchStore(client as unknown as ConstructorParameters<typeof PostgresKillSwitchStore>[0]);
        let reads = 0;
        let slow: Promise<Awaited<ReturnType<typeof store.list>>> | undefined;
        const snapshot = new KillSwitchSnapshot();
        snapshot.attach({ list: () => {
          reads += 1;
          if (reads === 2) {
            slow = client.query('SELECT pg_sleep(6)').then(() => store.list());
            return slow;
          }
          return store.list();
        } });
        const policy = new PolicyEngine({ allowedActions: ['sandbox_exec'], liveKillSwitches: () => snapshot.current() });
        const request = { actor: 'agent:fixture', action: 'sandbox_exec', resource: 'fixture' };
        await snapshot.refresh();
        expect(policy.authorize(request).result).toBe('allow');
        await snapshot.refresh();
        expect(policy.authorize(request).result).toBe('deny');
        await snapshot.refresh();
        expect(reads).toBe(2);
        await slow;
        await new Promise<void>((resolve) => { setImmediate(resolve); });
        expect(policy.authorize(request).result).toBe('deny');
        await snapshot.refresh();
        expect(reads).toBe(3);
        expect(policy.authorize(request).result).toBe('allow');
      } finally {
        client.release();
      }
    } finally {
      await pool.end();
    }
  }, 20_000);
});
