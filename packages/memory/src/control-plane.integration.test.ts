import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import type { ApprovalRecord } from '@buildasaas/approvals';

import {
  ALERT_EVENT_TYPE,
  PostgresAlertStore,
  PostgresApprovalStore,
  PostgresEventLog,
  PostgresRunStore,
  createPool,
  runMigrations,
} from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

/** Every row is namespaced by this suite's own ids; nothing is truncated (sibling suites share the DB). */
const TAG = `cp-${Date.now()}-${randomUUID().slice(0, 8)}`;

function pending(id: string, runId: string): ApprovalRecord {
  return {
    id,
    runId,
    stageId: 'approve:deploy',
    gateKey: 'deploy',
    operations: [`deploy ${runId}`],
    requiredRoles: [],
    raisedAt: Date.now() - 1000,
    decidedAt: null,
    outcome: null,
    actor: null,
    role: null,
    rationale: null,
    latencyMs: null,
  };
}

describeDb('control-plane reads <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('lists runs newest first and narrows by status without merging states', async () => {
    const runs = new PostgresRunStore(pool);
    const a = `${TAG}-run-a`;
    const b = `${TAG}-run-b`;
    await runs.request({ runId: a, kind: 'product', actor: 'operator' });
    await runs.request({ runId: b, kind: 'product', actor: 'operator' });
    await runs.finish(a, 'unresolved', 'lost effect');

    const listed = (await runs.list({ limit: 500 })).filter((run) => run.runId.startsWith(TAG));
    expect(listed.map((run) => run.runId)).toEqual([b, a]);

    const unresolved = await runs.list({ status: 'unresolved', limit: 500 });
    expect(unresolved.some((run) => run.runId === a)).toBe(true);
    expect(unresolved.some((run) => run.runId === b)).toBe(false);
  });

  it('reads one run timeline, and tails the chain from a sequence without replay', async () => {
    const log = new PostgresEventLog(pool);
    const runId = `${TAG}-timeline`;
    const first = await log.append({ actor: 'system', type: 'run.started', payload: { runId } });
    await log.append({ actor: 'system', type: 'run.started', payload: { runId: `${TAG}-other` } });
    const last = await log.append({ actor: 'system', type: 'run.finished', payload: { runId } });

    const timeline = await log.readByRun(runId);
    expect(timeline.map((event) => event.seq)).toEqual([first.seq, last.seq]);

    const tail = await log.readSince(first.seq, 5000);
    expect(tail[0]?.seq).toBeGreaterThan(first.seq);
    expect(tail.some((event) => event.seq === last.seq)).toBe(true);
    expect(tail.some((event) => event.seq === first.seq)).toBe(false);
  });

  it('commits a decision and its audit record together, or neither', async () => {
    const store = new PostgresApprovalStore(pool);
    const events = new PostgresEventLog(pool);
    const runId = `${TAG}-audited`;

    // An audit record that cannot be written rolls the decision back.
    const failing = randomUUID();
    await store.record(pending(failing, runId));
    await expect(
      store.decide(
        failing,
        { outcome: 'approved', actor: 'operator', role: null, rationale: 'x' },
        () => {
          throw new Error('audit unavailable');
        },
      ),
    ).rejects.toThrow('audit unavailable');
    expect((await store.get(failing))?.decidedAt).toBeNull();

    // A decision that lands carries exactly one audit record, in the chain.
    const landing = randomUUID();
    await store.record(pending(landing, runId));
    const decided = await store.decide(
      landing,
      { outcome: 'approved', actor: 'operator', role: null, rationale: 'ok' },
      (record) => ({
        actor: 'operator',
        type: 'approval.decided',
        payload: { runId: record.runId, approvalId: landing, outcome: record.outcome },
      }),
    );
    expect(decided?.outcome).toBe('approved');
    const audited = (await events.readByRun(runId)).filter(
      (event) => event.type === 'approval.decided',
    );
    expect(audited).toHaveLength(1);
    expect((await events.verify()).valid).toBe(true);
  });

  it('lets exactly one of two concurrent decisions land', async () => {
    const store = new PostgresApprovalStore(pool);
    const id = randomUUID();
    await store.record(pending(id, `${TAG}-approval`));
    expect((await store.listPending(1000)).some((record) => record.id === id)).toBe(true);

    const decide = (outcome: 'approved' | 'denied') =>
      store.decide(id, { outcome, actor: 'operator', role: null, rationale: outcome });
    const results = await Promise.all([decide('approved'), decide('denied')]);
    const landed = results.filter((result) => result !== null);
    expect(landed).toHaveLength(1);

    const stored = await store.get(id);
    expect(stored?.outcome).toBe(landed[0]?.outcome);
    expect(stored?.latencyMs).toBeGreaterThanOrEqual(0);
    expect((await store.listPending(1000)).some((record) => record.id === id)).toBe(false);
  });

  it('acknowledges an alert once, and refuses to acknowledge something that is not an alert', async () => {
    const log = new PostgresEventLog(pool);
    const alerts = new PostgresAlertStore(pool);
    const raised = await log.append({
      actor: 'system',
      type: ALERT_EVENT_TYPE,
      payload: { rule: TAG },
    });
    const other = await log.append({
      actor: 'system',
      type: 'run.started',
      payload: { runId: TAG },
    });

    expect(
      (await alerts.list({ unackedOnly: true, limit: 1000 })).some((a) => a.seq === raised.seq),
    ).toBe(true);
    expect(await alerts.ack(raised.seq, 'operator')).toBe('acked');
    expect(await alerts.ack(raised.seq, 'operator')).toBe('already-acked');
    expect(await alerts.ack(other.seq, 'operator')).toBe('not-found');

    const after = await alerts.list({ limit: 1000 });
    const acked = after.find((a) => a.seq === raised.seq);
    expect(acked?.ackedBy).toBe('operator');
    expect(
      (await alerts.list({ unackedOnly: true, limit: 1000 })).some((a) => a.seq === raised.seq),
    ).toBe(false);

    expect((await log.verify()).valid).toBe(true);
  });
});
