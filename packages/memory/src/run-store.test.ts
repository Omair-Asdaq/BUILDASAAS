import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { PostgresRunStore } from './run-store.js';
import type { RecoveryEvidence } from './run-store.js';

describe('PostgresRunStore start boundary', () => {
  it('refuses a start when the guarded update matched no run', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 0 });
    const runs = new PostgresRunStore({ query } as unknown as Pool);

    await expect(runs.start('terminal')).rejects.toThrow(/cannot start/i);
    expect(query.mock.calls[0]?.[0]).toContain("status IN ('pending', 'running')");
  });

  it('accepts a start when the guarded update succeeds', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 1 });
    const runs = new PostgresRunStore({ query } as unknown as Pool);

    await expect(runs.start('pending')).resolves.toBeUndefined();
  });

  it('refuses a finish when the guarded update matched no run', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 0 });
    const runs = new PostgresRunStore({ query } as unknown as Pool);
    await expect(runs.finish('terminal', 'succeeded')).rejects.toThrow(/cannot finish/i);
  });
});

describe('PostgresRunStore intent reservation', () => {
  it('reports whether the atomic insert reserved the run ID', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rowCount: 0 });
    const runs = new PostgresRunStore({ query } as unknown as Pool);
    const input = { runId: 'one', kind: 'build' as const, actor: 'operator' };
    await expect(runs.requestNew(input)).resolves.toBe(true);
    await expect(runs.requestNew(input)).resolves.toBe(false);
    expect(query.mock.calls[0]?.[0]).toContain('ON CONFLICT (id) DO NOTHING');
  });
});

describe('reconciliation notice transaction', () => {
  it('rolls back if the audit event cannot be appended', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rowCount: null }) // BEGIN
      .mockResolvedValueOnce({ rowCount: 1 }) // stale run under row lock
      .mockResolvedValueOnce({ rowCount: 0 }) // no recent notice
      .mockRejectedValueOnce(new Error('audit unavailable')) // chain lock
      .mockResolvedValueOnce({ rowCount: null }); // ROLLBACK
    const release = vi.fn();
    const runs = new PostgresRunStore({ connect: () => Promise.resolve({ query, release }) } as unknown as Pool);

    await expect(runs.recordReconciliationNotice({
      runId: 'run-1', previousStatus: 'running', ageMs: 120_000, unappliedEffects: 1, reason: 'unknown',
    }, 60_000, 3_600_000)).rejects.toThrow('audit unavailable');
    expect(query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
    expect(release).toHaveBeenCalledOnce();
  });
});

describe('operator recovery evidence', () => {
  function storeWithNoConnection(): { runs: PostgresRunStore; query: ReturnType<typeof vi.fn> } {
    const query = vi.fn();
    const connect = vi.fn(() => {
      throw new Error('the database must not be touched');
    });
    return { runs: new PostgresRunStore({ query, connect } as unknown as Pool), query };
  }

  it('refuses a verdict that does not attest the work stopped', async () => {
    const { runs, query } = storeWithNoConnection();
    await expect(runs.resolveStalled('run-1', {
      status: 'unresolved',
      reason: 'abandoned',
      evidence: { workStopped: false, reference: 'OPS-1' } as unknown as RecoveryEvidence,
    })).rejects.toThrow(/work has stopped/i);
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses a verdict with no evidence reference', async () => {
    const { runs } = storeWithNoConnection();
    await expect(runs.resolveStalled('run-1', {
      status: 'failed',
      reason: 'abandoned',
      evidence: { workStopped: true, reference: '  ' },
    })).rejects.toThrow(/reference/i);
  });

  it('does not accept success as a hand-set verdict', async () => {
    const { runs } = storeWithNoConnection();
    await expect(runs.resolveStalled('run-1', {
      status: 'succeeded' as unknown as 'failed',
      reason: 'looks fine to me',
      evidence: { workStopped: true, reference: 'OPS-1' },
    })).rejects.toThrow(/unknown verdict/i);
  });

  it('refuses an escalation without evidence that the work stopped', async () => {
    const { runs, query } = storeWithNoConnection();
    await expect(runs.escalateStalledClaim(
      { runId: 'run-1', stageKey: 'code', effectKey: 'write:src/add.mjs' },
      { reason: 'needs a human', evidence: { workStopped: true, reference: '' } },
    )).rejects.toThrow(/reference/i);
    expect(query).not.toHaveBeenCalled();
  });

  it('records the verdict with its audit event, clears the dispatch payload, and commits once', async () => {
    const query = vi.fn((sql: string) => {
      if (sql.startsWith('SELECT status FROM run')) {
        return Promise.resolve({ rowCount: 1, rows: [{ status: 'running' }] });
      }
      if (sql.includes('count(*)')) {
        return Promise.resolve({ rowCount: 1, rows: [{ count: '2' }] });
      }
      return Promise.resolve({ rowCount: 1, rows: [] });
    });
    const release = vi.fn();
    const runs = new PostgresRunStore({ connect: () => Promise.resolve({ query, release }) } as unknown as Pool);

    const result = await runs.resolveStalled('run-1', {
      status: 'unresolved',
      reason: 'worker stopped before the effect was recorded',
      evidence: { workStopped: true, reference: 'OPS-4821' },
    }, (resolution) => ({ actor: 'operator', type: 'run.recovery_resolved', payload: resolution }));

    expect(result).toEqual({ outcome: 'resolved', runId: 'run-1', status: 'unresolved', stalledEffects: 2 });
    const statements = query.mock.calls.map((call) => String(call[0]));
    expect(statements.some((sql) => sql.includes('dispatch_request = NULL'))).toBe(true);
    expect(statements.filter((sql) => sql === 'COMMIT')).toHaveLength(1);
    expect(statements).not.toContain('ROLLBACK');
    // The claims are never touched: no DELETE, no applied_at write, no owner change.
    expect(statements.some((sql) => /DELETE\s+FROM\s+stage_effect|applied_at\s*=\s*COALESCE|owner_token\s*=/i.test(sql))).toBe(false);
    expect(release).toHaveBeenCalledOnce();
  });

  it('leaves an already-terminal run alone and writes no audit record', async () => {
    const audit = vi.fn();
    const query = vi.fn((sql: string) => {
      if (sql.startsWith('SELECT status FROM run')) {
        return Promise.resolve({ rowCount: 1, rows: [{ status: 'succeeded' }] });
      }
      return Promise.resolve({ rowCount: 1, rows: [] });
    });
    const runs = new PostgresRunStore({ connect: () => Promise.resolve({ query, release: vi.fn() }) } as unknown as Pool);

    await expect(runs.resolveStalled('run-1', {
      status: 'unresolved',
      reason: 'abandoned',
      evidence: { workStopped: true, reference: 'OPS-1' },
    }, audit)).resolves.toEqual({ outcome: 'already-terminal', status: 'succeeded' });
    expect(audit).not.toHaveBeenCalled();
  });
});
