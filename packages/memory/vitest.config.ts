import { defineConfig } from 'vitest/config';

/**
 * These suites share one PostgreSQL and Redis. Some work is deliberately corpus-wide — `maintain()`
 * reads every `knowledge_item` and deletes low-value working rows — so running files in parallel lets
 * one suite's global sweep race another suite's assertions. Run files in sequence, and give a
 * database round-trip on a loaded machine more than the unit-test default of 5s.
 */
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
