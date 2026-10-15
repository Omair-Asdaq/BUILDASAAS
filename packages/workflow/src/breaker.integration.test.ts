import { describe, expect, it } from 'vitest';

import { BullMqEngine, createWorker } from './index.js';
import type { BreakerTrip } from './index.js';

// verify-db:requires REDIS_INTEGRATION=1 — this suite needs a live Redis, which the default
// `pnpm verify` does not start. Gated on an explicit opt-in so it is a named gate, never a silent
// skip: opting in without REDIS_URL fails loudly rather than reporting green.
const enabled = process.env.REDIS_INTEGRATION === '1';
const redisUrl = process.env.REDIS_URL ?? '';
if (enabled && redisUrl === '') {
  throw new Error('REDIS_INTEGRATION=1 requires REDIS_URL to be set — a silent skip is not a pass');
}
/** Unique per run: breaker counters live in Redis for a day, so a reused name would start warm. */
const RUN = Date.now();
const QUEUE_TRIP = `buildasaas-breaker-trip-${RUN}`;
const QUEUE_RESET = `buildasaas-breaker-reset-${RUN}`;

/**
 * R3: repeated failure must stop the system from hammering a broken job.
 *
 * The first test was written before the breaker existed and failed with `expected false to be true`
 * — nothing paused the worker. It is deliberately not passing a threshold, so it also pins the
 * default (three consecutive failures).
 */
describe.skipIf(!enabled)('failure breaker <-> redis integration', () => {
  it('short-circuits only the tripped job name after three consecutive failures, reporting once', async () => {
    const engine = new BullMqEngine(redisUrl, QUEUE_TRIP, { attempts: 1, backoffMs: 0 });
    const trips: BreakerTrip[] = [];
    const worker = createWorker(redisUrl, () => Promise.reject(new Error('always fails')), {
      queueName: QUEUE_TRIP,
      breaker: {
        onTrip: (trip) => {
          trips.push(trip);
        },
      },
    });

    let failures = 0;
    let notify: () => void = () => {};
    const reached = new Promise<void>((resolve) => {
      notify = resolve;
    });
    worker.on('failed', () => {
      failures += 1;
      if (failures >= 3) {
        notify();
      }
    });

    try {
      for (let index = 0; index < 5; index += 1) {
        await engine.start({ runId: `${QUEUE_TRIP}-${index}`, request: {} });
      }
      await reached;
      // Give the breaker its tick to act on the threshold it just crossed.
      await new Promise((resolve) => setTimeout(resolve, 250));

      // The whole worker is NOT paused: a single bad job name must not halt unrelated jobs on the
      // queue, so the short-circuit is scoped to the tripped name (see breaker.test.ts for the proof
      // that an unrelated name still processes).
      expect(worker.isPaused()).toBe(false);
      expect(trips).toHaveLength(1);
      expect(trips[0]?.failures).toBe(3);
    } finally {
      await worker.close();
      await engine.close();
    }
  }, 30_000);

  it('does not trip when a success breaks the run of failures', async () => {
    const engine = new BullMqEngine(redisUrl, QUEUE_RESET, { attempts: 1, backoffMs: 0 });
    let calls = 0;
    let trips = 0;

    const worker = createWorker(
      redisUrl,
      () => {
        calls += 1;
        // fail, fail, succeed, fail, fail — three consecutive never happens.
        return calls === 3 ? Promise.resolve() : Promise.reject(new Error('flaky'));
      },
      {
        queueName: QUEUE_RESET,
        breaker: {
          threshold: 3,
          onTrip: () => {
            trips += 1;
          },
        },
      },
    );

    let failed = 0;
    let completed = 0;
    const settled = new Promise<void>((resolve) => {
      const check = (): void => {
        if (failed + completed === 5) {
          resolve();
        }
      };
      worker.on('failed', () => {
        failed += 1;
        check();
      });
      worker.on('completed', () => {
        completed += 1;
        check();
      });
    });

    try {
      for (let index = 0; index < 5; index += 1) {
        await engine.start({ runId: `${QUEUE_RESET}-${index}`, request: {} });
      }
      await settled;
      await new Promise((resolve) => setTimeout(resolve, 250));

      expect(calls).toBe(5);
      expect(trips).toBe(0);
      expect(worker.isPaused()).toBe(false);
    } finally {
      await worker.close();
      await engine.close();
    }
  }, 30_000);
});
