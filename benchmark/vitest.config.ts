import { defineConfig } from 'vitest/config';

/**
 * The unit suite is `src/**` only.
 *
 * `tasks/**` holds benchmark material: workspace snapshots (which may contain a `.test.ts` suite
 * belonging to the *task*, not to this repository) and the hidden acceptance tests that are the
 * answer key. Running those as unit tests would both fail for the wrong reason and leak the answer
 * key into an ordinary test summary.
 */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
});
