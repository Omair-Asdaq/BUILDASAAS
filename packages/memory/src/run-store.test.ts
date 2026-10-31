import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { PostgresRunStore } from './run-store.js';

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
