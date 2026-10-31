import { describe, expect, it, vi } from 'vitest';

import { reconcileRuns } from './reconcile.js';

describe('stale run detection', () => {
  it('does not terminalize pending or running work merely because it is old', async () => {
    const resolve = vi.fn().mockResolvedValue(true);
    const runs = {
      listUnfinished: () => Promise.resolve([
        { runId: 'waiting', status: 'pending' as const, requestedAt: '2026-01-01T00:00:00.000Z', startedAt: null },
        { runId: 'active', status: 'running' as const, requestedAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' },
      ]),
      countUnappliedEffects: () => Promise.resolve(1),
      resolve,
    };
    const report = await reconcileRuns({ runs, staleAfterMs: 60_000 });

    expect(resolve).not.toHaveBeenCalled();
    expect(report.suspected.map((finding) => finding.runId)).toEqual(['waiting', 'active']);
  });
});
