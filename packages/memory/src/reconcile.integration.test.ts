import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresEffectLedger, PostgresRunStore, createPool, reconcileRuns, runMigrations } from './index.js';
import type { ReconciliationFinding } from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

/**
 * R56 at the database: runs that never reached a terminal state are resolved to `unresolved` and
 * reported, never re-run.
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
      onResolved: (finding) => {
        findings.push(finding);
        return Promise.resolve();
      },
    });
    return findings;
  }

  it('resolves a run whose job was never consumed, and says so', async () => {
    const runId = `run-lost-${Date.now()}`;
    await runs.request({ runId, kind: 'build', actor: 'tester' });
    await ageRequestedAt(runId);

    const findings = await sweep();

    const mine = findings.find((finding) => finding.runId === runId);
    expect(mine?.previousStatus).toBe('pending');
    expect(mine?.reason).toMatch(/never consumed/);
    expect(mine?.unappliedEffects).toBe(0);
    expect((await runs.get(runId))?.status).toBe('unresolved');
  });

  it('resolves a delivery that died, flagging the effects whose outcome is unknown', async () => {
    const runId = `run-dead-${Date.now()}`;
    await runs.request({ runId, kind: 'build', actor: 'tester' });
    await runs.start(runId);
    // What a process killed mid-effect leaves: claimed, never completed.
    await new PostgresEffectLedger(pool).claim(
      { runId, stageKey: 'charge', effectKey: 'charge' },
      'read',
    );
    await ageRequestedAt(runId);

    const findings = await sweep();

    const mine = findings.find((finding) => finding.runId === runId);
    expect(mine?.previousStatus).toBe('running');
    expect(mine?.unappliedEffects).toBe(1);
    expect(mine?.reason).toMatch(/whether they were applied is unknown/);
    expect((await runs.get(runId))?.status).toBe('unresolved');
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
});
