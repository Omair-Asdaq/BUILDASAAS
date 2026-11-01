import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresEffectLedger, PostgresEventLog, PostgresRunStore, createPool, reconcileRuns, runMigrations } from './index.js';
import type { ReconciliationFinding } from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

/**
 * Stale runs are reported for investigation, not terminalized on age alone.
 *
 * The sweep is a global query, and sibling gated suites run in parallel against this database, so the
 * tests age their **own** rows past a threshold that fresh runs cannot reach. Without that, the sweep
 * would resolve another suite's in-flight run — the isolation class this repository has already been
 * bitten by twice.
 */
describeDb('run reconciliation <-> postgres', () => {
  let pool: Pool;
  let runs: PostgresRunStore;

  /** Well past any run a sibling suite created a moment ago, and well inside what these tests age to. */
  const STALE_AFTER_MS = 60_000;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    runs = new PostgresRunStore(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  async function ageRequestedAt(runId: string): Promise<void> {
    await pool.query(`UPDATE run SET requested_at = now() - interval '5 minutes' WHERE id = $1`, [runId]);
  }

  async function sweep(): Promise<ReconciliationFinding[]> {
    const findings: ReconciliationFinding[] = [];
    await reconcileRuns({
      runs,
      staleAfterMs: STALE_AFTER_MS,
      onSuspected: (finding) => {
        findings.push(finding);
        return Promise.resolve();
      },
    });
    return findings;
  }

  it('reports an old pending run without asserting that it was lost', async () => {
    const runId = `run-lost-${Date.now()}`;
    await runs.request({ runId, kind: 'build', actor: 'tester' });
    await ageRequestedAt(runId);

    const findings = await sweep();

    const mine = findings.find((finding) => finding.runId === runId);
    expect(mine?.previousStatus).toBe('pending');
    expect(mine?.reason).toMatch(/may be queued, dispatching, or lost/);
    expect(mine?.unappliedEffects).toBe(0);
    expect((await runs.get(runId))?.status).toBe('pending');
  });

  it('reports an old running delivery and its unknown effects without closing it', async () => {
    const runId = `run-dead-${Date.now()}`;
    await runs.request({ runId, kind: 'build', actor: 'tester' });
    await runs.start(runId);
    // What a process killed mid-effect leaves: claimed, never completed.
    await new PostgresEffectLedger(pool).claim(
      { runId, stageKey: 'charge', effectKey: 'charge' },
      'read',
      'fixture-owner',
    );
    await ageRequestedAt(runId);

    const findings = await sweep();

    const mine = findings.find((finding) => finding.runId === runId);
    expect(mine?.previousStatus).toBe('running');
    expect(mine?.unappliedEffects).toBe(1);
    expect(mine?.reason).toMatch(/whether they were applied is unknown/);
    expect((await runs.get(runId))?.status).toBe('running');
  });

  it('leaves a run that reached a terminal state alone', async () => {
    const runId = `run-done-${Date.now()}`;
    await runs.request({ runId, kind: 'build', actor: 'tester' });
    await runs.start(runId);
    await runs.finish(runId, 'succeeded');
    await ageRequestedAt(runId);

    const findings = await sweep();

    expect(findings.some((finding) => finding.runId === runId)).toBe(false);
    // The verdict stands: the sweep does not overwrite what already happened.
    expect((await runs.get(runId))?.status).toBe('succeeded');
  });

  it('refuses to start a terminal or missing run', async () => {
    const runId = `run-terminal-${Date.now()}`;
    await runs.request({ runId, kind: 'build', actor: 'tester' });
    await runs.start(runId);
    await runs.finish(runId, 'failed');

    await expect(runs.start(runId)).rejects.toThrow(/cannot start/i);
    await expect(runs.start(`${runId}-missing`)).rejects.toThrow(/cannot start/i);
    await expect(runs.finish(runId, 'succeeded')).rejects.toThrow(/cannot finish/i);
    await expect(runs.finish(`${runId}-missing`, 'succeeded')).rejects.toThrow(/cannot finish/i);
    expect((await runs.get(runId))?.status).toBe('failed');
  });

  it('reserves a run ID for exactly one concurrent requester', async () => {
    const runId = `run-reservation-${Date.now()}`;
    const outcomes = await Promise.all([
      runs.requestNew({ runId, kind: 'build', actor: 'first' }),
      runs.requestNew({ runId, kind: 'research', actor: 'second' }),
    ]);
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(outcomes.filter((created) => !created)).toHaveLength(1);
  });

  it('writes one throttled notice when concurrent sweepers observe the same run', async () => {
    const runId = `run-notice-${Date.now()}`;
    await runs.request({ runId, kind: 'build', actor: 'tester' });
    await ageRequestedAt(runId);
    const finding = (await sweep()).find((item) => item.runId === runId);
    expect(finding).toBeDefined();
    if (finding === undefined) throw new Error('expected a stale finding');

    const recorded = await Promise.all([
      runs.recordReconciliationNotice(finding, STALE_AFTER_MS, 3_600_000),
      runs.recordReconciliationNotice(finding, STALE_AFTER_MS, 3_600_000),
    ]);
    expect(recorded.filter(Boolean)).toHaveLength(1);
    const log = new PostgresEventLog(pool);
    expect((await log.readByRun(runId)).filter((event) => event.type === 'run.reconciliation_suspected')).toHaveLength(1);
    expect(await log.verify()).toEqual({ valid: true, brokenAtSeq: null });
    expect(await new PostgresRunStore(pool).recordReconciliationNotice(finding, STALE_AFTER_MS, 3_600_000)).toBe(false);
    expect((await runs.get(runId))?.status).toBe('pending');
    await runs.start(runId);
    await runs.finish(runId, 'succeeded');
    expect(await runs.recordReconciliationNotice(finding, STALE_AFTER_MS, 3_600_000)).toBe(false);
  });

  it('retains explicit resolution for an independently investigated run', async () => {
    const runId = `run-manual-${Date.now()}`;
    await runs.request({ runId, kind: 'build', actor: 'tester' });
    expect(await runs.resolve(runId, 'unresolved', 'operator investigated the delivery')).toBe(true);
    expect((await runs.get(runId))?.status).toBe('unresolved');
  });
});
