import { defineConfig } from 'vitest/config';

/**
 * The repository's own tests (`*.test.ts`), for `suite.mjs`. A hidden acceptance test is named
 * `*.acceptance.ts` and is excluded twice over: it never matches this pattern, and it is never in the
 * workspace this runs in.
 *
 * `cacheDir` is in `/tmp` because the sandbox mounts the image rootfs read-only.
 */
export default defineConfig({
  cacheDir: '/tmp/vitest-cache',
  test: {
    include: ['**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/*.acceptance.ts'],
  },
});
