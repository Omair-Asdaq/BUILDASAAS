import { MIGRATIONS } from '@buildasaas/memory';
import { describe, expect, it } from 'vitest';

import { EFFECT_CLAIM_EPOCH, assertQueueDrained, enforceDrain, loadDrainMode } from './drain.js';
import type { DrainProbe, EpochStore } from './drain.js';

function probe(workers: number, active: number): DrainProbe {
  return {
    countWorkers: () => Promise.resolve(workers),
    countActive: () => Promise.resolve(active),
  };
}

function epochs(initial: string | null): { store: EpochStore; adopted: string[] } {
  const adopted: string[] = [];
  let current = initial;
  return {
    adopted,
    store: {
      current: () => Promise.resolve(current),
      adopt: (epoch) => {
        adopted.push(epoch);
        const previous = current;
        current = epoch;
        return Promise.resolve({ previous, changed: previous !== epoch });
      },
    },
  };
}

describe('drain check across the effect-claim epoch', () => {
  it('refuses while another worker is connected to the queue', async () => {
    await expect(assertQueueDrained(probe(1, 0), 'q')).rejects.toThrow(/not drained/);
    await expect(assertQueueDrained(probe(1, 0), 'q')).rejects.toThrow(/1 live worker connection/);
  });

  it('refuses while a job is active, because a dead worker may still hold its lock', async () => {
    await expect(assertQueueDrained(probe(0, 2), 'q')).rejects.toThrow(/2 active job/);
  });

  it('passes only when nothing is connected and nothing is running', async () => {
    await expect(assertQueueDrained(probe(0, 0), 'q')).resolves.toBeUndefined();
  });

  it('propagates a probe failure instead of starting unverified', async () => {
    const broken: DrainProbe = {
      countWorkers: () => Promise.reject(new Error('redis unavailable')),
      countActive: () => Promise.resolve(0),
    };
    await expect(assertQueueDrained(broken, 'q')).rejects.toThrow('redis unavailable');
  });

  it.each([Number.NaN, Infinity, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    'refuses invalid drain counts (%s) without adopting the epoch', async (invalid) => {
      for (const [workers, active] of [[invalid, 0], [0, invalid]]) {
        const fake = epochs(null);
        await expect(enforceDrain({ mode: 'boundary', probe: probe(workers!, active!),
          epochs: fake.store, queueName: 'q' })).rejects.toThrow(/invalid.*counts/);
        expect(fake.adopted).toEqual([]);
      }
    },
  );

  it('does not probe at all outside the boundary', async () => {
    const untouched: DrainProbe = {
      countWorkers: () => Promise.reject(new Error('must not be probed')),
      countActive: () => Promise.reject(new Error('must not be probed')),
    };
    const fake = epochs(EFFECT_CLAIM_EPOCH);
    await expect(
      enforceDrain({ mode: 'boundary', probe: untouched, epochs: fake.store, queueName: 'q' }),
    ).resolves.toEqual({ checked: false, previousEpoch: EFFECT_CLAIM_EPOCH });
    expect(fake.adopted).toEqual([]);
  });

  it('checks and records the epoch when crossing the boundary', async () => {
    const fake = epochs(null);
    await expect(
      enforceDrain({ mode: 'boundary', probe: probe(0, 0), epochs: fake.store, queueName: 'q' }),
    ).resolves.toEqual({ checked: true, previousEpoch: null });
    expect(fake.adopted).toEqual([EFFECT_CLAIM_EPOCH]);
  });

  it('refuses to cross the boundary while an old worker is still live, and records nothing', async () => {
    const fake = epochs('pre-0019');
    await expect(
      enforceDrain({ mode: 'boundary', probe: probe(3, 0), epochs: fake.store, queueName: 'q' }),
    ).rejects.toThrow(/not drained/);
    expect(fake.adopted).toEqual([]);
  });

  it('checks on every boot in always mode', async () => {
    const fake = epochs(EFFECT_CLAIM_EPOCH);
    await expect(
      enforceDrain({ mode: 'always', probe: probe(0, 0), epochs: fake.store, queueName: 'q' }),
    ).resolves.toEqual({ checked: true, previousEpoch: EFFECT_CLAIM_EPOCH });
    await expect(
      enforceDrain({ mode: 'always', probe: probe(1, 0), epochs: fake.store, queueName: 'q' }),
    ).rejects.toThrow(/not drained/);
  });

  it('defaults to the boundary and refuses an unknown mode', () => {
    expect(loadDrainMode({})).toBe('boundary');
    expect(loadDrainMode({ WORKER_DRAIN_CHECK: 'always' })).toBe('always');
    expect(loadDrainMode({ WORKER_DRAIN_CHECK: ' boundary ' })).toBe('boundary');
    expect(() => loadDrainMode({ WORKER_DRAIN_CHECK: 'off' })).toThrow(/boundary.*always|always.*boundary/);
  });

  it('keeps the epoch identifier tied to the migration it guards', () => {
    // The epoch the guard expects is a literal inside the migration SQL, so this pins the constant to a
    // migration that exists: `0019_effect_claim_owner` alone no longer describes this boundary. Change
    // one without the other and this fails here, or the PostgreSQL suite fails on the guard itself.
    expect(MIGRATIONS.map((migration) => migration.id)).toContain(EFFECT_CLAIM_EPOCH);
  });
});
