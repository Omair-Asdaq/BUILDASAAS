import { describe, expect, it } from 'vitest';
import { InMemoryKnowledgeStore, MemoryGovernor } from '@buildasaas/memory';
import { InMemoryEventSink } from '@buildasaas/runtime';

import { MAINTENANCE_JOB, runMaintenance, runScheduledMaintenance } from './maintenance.js';

const AT = '2026-06-01T00:00:00.000Z';

function deps(): { governor: MemoryGovernor; eventLog: InMemoryEventSink } {
  return {
    governor: new MemoryGovernor({
      store: new InMemoryKnowledgeStore(),
      now: () => Date.parse(AT),
      retentionDays: 30,
    }),
    eventLog: new InMemoryEventSink(),
  };
}

/** A pool stand-in that reports whether the advisory lock could be taken. */
function fakePool(locked: boolean): { connect: () => Promise<unknown> } {
  return {
    connect: () =>
      Promise.resolve({
        query: (sql: string) =>
          Promise.resolve({ rows: sql.includes('pg_try_advisory_lock') ? [{ locked }] : [] }),
        release: () => undefined,
      }),
  };
}

describe('maintenance job', () => {
  it('runs maintain and records a summary event', async () => {
    const { governor, eventLog } = deps();

    const report = await runMaintenance({ governor, eventLog, at: AT });

    expect(report).toHaveProperty('items');
    expect(eventLog.types()).toEqual(['memory.maintained']);
    const event = eventLog.events[0];
    expect(event?.payload).toMatchObject({ pruned: 0, items: 0 });
  });

  it('runs under an advisory lock and reports the pass (C1)', async () => {
    const { governor, eventLog } = deps();
    const pool = fakePool(true) as unknown as Parameters<typeof runScheduledMaintenance>[0]['pool'];

    const outcome = await runScheduledMaintenance({ governor, eventLog, pool, at: AT });

    expect(outcome.ran).toBe(true);
    expect(eventLog.types()).toEqual(['memory.maintained']);
  });

  it('skips the pass when another worker holds the lock', async () => {
    const { governor, eventLog } = deps();
    const pool = fakePool(false) as unknown as Parameters<typeof runScheduledMaintenance>[0]['pool'];

    const outcome = await runScheduledMaintenance({ governor, eventLog, pool, at: AT });

    expect(outcome).toEqual({ ran: false });
    expect(eventLog.types()).toEqual([]);
  });

  it('names the job', () => {
    expect(MAINTENANCE_JOB).toBe('memory.maintain');
  });
});
