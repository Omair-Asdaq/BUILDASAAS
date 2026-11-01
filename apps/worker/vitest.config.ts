import { defineConfig } from 'vitest/config';

/**
 * These suites share one PostgreSQL and Redis, and the crash-recovery cases wait on BullMQ's lock
 * and stall timers. Running files in parallel makes every one of them compete for the same
 * connections and event loop. Run files in sequence, and allow an integration round-trip on a loaded
 * machine more than the unit-test default of 5s; the long BullMQ cases keep their own larger bounds.
 */
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
