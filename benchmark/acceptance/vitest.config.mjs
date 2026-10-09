import { defineConfig } from 'vitest/config';

/**
 * The hidden acceptance tests are named `*.acceptance.ts`, which no other runner picks up by
 * accident, and this config is the only thing that includes them.
 *
 * `cacheDir` is in `/tmp` because the sandbox mounts the image rootfs read-only; Vite writes its
 * dependency cache to the cache directory and would otherwise fail on a read-only filesystem.
 */
export default defineConfig({
  cacheDir: '/tmp/vitest-cache',
  test: {
    include: ['**/*.acceptance.ts'],
  },
});
