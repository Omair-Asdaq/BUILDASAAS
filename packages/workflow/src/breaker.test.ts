import type { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';

import { ConsecutiveFailureBreaker } from './breaker.js';

/**
 * A minimal in-memory stand-in for the handful of Redis commands the breaker issues, so the
 * per-name short-circuit can be proven without a live Redis. `eval` emulates the single-step
 * INCR+EXPIRE the breaker sends; `set` with NX emulates the shared "reported" marker.
 */
class FakeRedis {
  private readonly counters = new Map<string, number>();
  private readonly markers = new Set<string>();

  eval(_script: string, _numKeys: number, key: string): Promise<number> {
    const next = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, next);
    return Promise.resolve(next);
  }

  set(key: string, _value: string, ..._rest: unknown[]): Promise<'OK' | null> {
    if (this.markers.has(key)) {
      return Promise.resolve(null);
    }
    this.markers.add(key);
    return Promise.resolve('OK');
  }

  exists(key: string): Promise<number> {
    return Promise.resolve(this.markers.has(key) ? 1 : 0);
  }

  del(key: string): Promise<number> {
    const removedCounter = this.counters.delete(key);
    const removedMarker = this.markers.delete(key);
    return Promise.resolve(removedCounter || removedMarker ? 1 : 0);
  }
}

function fakeRedis(): Redis {
  return new FakeRedis() as unknown as Redis;
}

describe('consecutive failure breaker', () => {
  it('lets one probe through while tripped, and a success closes it', async () => {
    const breaker = new ConsecutiveFailureBreaker(fakeRedis(), { threshold: 1 });
    await breaker.failed('run');
    expect(await breaker.tripped('run')).toBe(true);

    expect(await breaker.claimProbe('run')).toBe(true);
    expect(await breaker.claimProbe('run')).toBe(false);

    await breaker.succeeded('run');
    expect(await breaker.tripped('run')).toBe(false);
    expect(await breaker.claimProbe('run')).toBe(true);
  });

  it('short-circuits only the tripped job name, so unrelated jobs still process', async () => {
    const breaker = new ConsecutiveFailureBreaker(fakeRedis(), { threshold: 3 });
    expect(await breaker.failed('bad')).toBeNull();
    expect(await breaker.failed('bad')).toBeNull();
    expect((await breaker.failed('bad'))?.jobName).toBe('bad');

    // The worker's per-name gate: refuse only the job whose own name is tripped.
    const process = async (name: string): Promise<string> =>
      (await breaker.tripped(name)) ? 'refused' : 'processed';

    expect(await process('bad')).toBe('refused');
    expect(await process('good')).toBe('processed');
  });

  it('reports the trip once, even across instances sharing the marker', async () => {
    const redis = fakeRedis();
    const first = new ConsecutiveFailureBreaker(redis, { threshold: 1 });
    const second = new ConsecutiveFailureBreaker(redis, { threshold: 1 });

    expect(await first.failed('job')).not.toBeNull();
    // The counter is shared in Redis, so the "reported" flag must be too: no duplicate alert.
    expect(await second.failed('job')).toBeNull();
  });

  it('resumes a job name once the trip is cleared', async () => {
    const breaker = new ConsecutiveFailureBreaker(fakeRedis(), { threshold: 1 });
    await breaker.failed('job');
    expect(await breaker.tripped('job')).toBe(true);

    await breaker.succeeded('job');
    expect(await breaker.tripped('job')).toBe(false);
  });

  it('rejects a threshold that is not a positive integer', () => {
    for (const threshold of [0, -1, 1.5, Number.NaN]) {
      expect(() => new ConsecutiveFailureBreaker(fakeRedis(), { threshold })).toThrow(
        /positive integer/,
      );
    }
  });
});