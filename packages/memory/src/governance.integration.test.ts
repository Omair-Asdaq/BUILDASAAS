import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresKillSwitchStore, PostgresPolicyDecisionStore, createPool, runMigrations } from './index.js';
import type { PolicyDecisionRecord } from '@buildasaas/shared-types';
import { describeDb, databaseUrl } from './test-gate.js';

/** Unique per run. The counts and the switch list are global, so both are namespaced rather than the
 * shared tables being truncated underneath a parallel sibling suite. */
const SUITE = `gov-${Date.now()}`;
const ACTION_DEPLOY = `${SUITE}-deploy`;
const ACTION_READ = `${SUITE}-read`;
const SCOPE_REF = `${SUITE}-product`;

describeDb('governance <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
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
    const ids: string[] = [];
    const record = async (action: string, result: PolicyDecisionRecord['result'], reason: string): Promise<void> => {
      const id = randomUUID();
      ids.push(id);
      await store.record({ ...base, id, action, result, reason });
    };
    await record(ACTION_DEPLOY, 'require_approval', 'irreversible');
    await record(ACTION_READ, 'allow', 'allowed');
    await record(ACTION_READ, 'allow', 'allowed');

    const counts = await store.countByAction();
    expect(counts[ACTION_DEPLOY]).toBe(1);
    expect(counts[ACTION_READ]).toBe(2);

    // `recent` is a global list, so assert on this run's own rows.
    const recent = (await store.recent(1000)).filter((entry) => ids.includes(entry.id));
    expect(recent).toHaveLength(3);
    // None of these carried a policy hash, so none reads back with one.
    expect(recent.every((entry) => entry.policyHash === undefined)).toBe(true);
  });

  it('keeps the hash of the policy a decision was made under', async () => {
    const store = new PostgresPolicyDecisionStore(pool);
    const id = randomUUID();
    await store.record({
      id,
      actor: 'agent:backend',
      action: ACTION_READ,
      resource: 'repo:x',
      result: 'allow',
      reason: 'allowed',
      context: null,
      at: new Date().toISOString(),
      policyHash: 'policy@1:0123456789abcdef',
    });
    const kept = (await store.recent(1000)).find((entry) => entry.id === id);
    expect(kept?.policyHash).toBe('policy@1:0123456789abcdef');
  });

  it('creates, replaces and reads kill switches', async () => {
    const store = new PostgresKillSwitchStore(pool);
    await store.set({ scope: 'product', scopeRef: SCOPE_REF, enabled: true, reason: 'incident' });
    expect(await store.isEnabled('product', SCOPE_REF)).toBe(true);

    const replaced = await store.set({ scope: 'product', scopeRef: SCOPE_REF, enabled: false, reason: 'resolved' });
    expect(replaced.enabled).toBe(false);
    expect(await store.isEnabled('product', SCOPE_REF)).toBe(false);

    const mine = (await store.list()).filter((entry) => entry.scopeRef === SCOPE_REF);
    expect(mine).toHaveLength(1);
  });
});
