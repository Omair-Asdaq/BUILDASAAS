import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresKillSwitchStore, PostgresPolicyDecisionStore, createPool, runMigrations } from './index.js';
import type { PolicyDecisionRecord } from '@buildasaas/shared-types';

const databaseUrl = process.env.DATABASE_URL ?? '';

describe.skipIf(databaseUrl === '')('governance <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    await pool.query('TRUNCATE policy_decision');
    await pool.query('TRUNCATE kill_switch');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists policy decisions and counts them by action', async () => {
    const store = new PostgresPolicyDecisionStore(pool);
    const base: Omit<PolicyDecisionRecord, 'id' | 'action' | 'result' | 'reason'> = {
      actor: 'agent:backend',
      resource: 'repo:x',
      context: { productId: 'p1' },
      at: new Date().toISOString(),
    };
    await store.record({ ...base, id: randomUUID(), action: 'deploy', result: 'require_approval', reason: 'irreversible' });
    await store.record({ ...base, id: randomUUID(), action: 'read', result: 'allow', reason: 'allowed' });
    await store.record({ ...base, id: randomUUID(), action: 'read', result: 'allow', reason: 'allowed' });

    expect(await store.countByAction()).toEqual({ deploy: 1, read: 2 });
    expect(await store.recent(10)).toHaveLength(3);
  });

  it('creates, replaces and reads kill switches', async () => {
    const store = new PostgresKillSwitchStore(pool);
    await store.set({ scope: 'global', scopeRef: null, enabled: true, reason: 'incident' });
    expect(await store.isEnabled('global', null)).toBe(true);

    const replaced = await store.set({ scope: 'global', scopeRef: null, enabled: false, reason: 'resolved' });
    expect(replaced.enabled).toBe(false);
    expect(await store.isEnabled('global', null)).toBe(false);
    expect(await store.list()).toHaveLength(1);
  });
});
