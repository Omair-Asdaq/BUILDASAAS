import { configDefaults, defineConfig } from 'vitest/config';

/**
 * `live.test.ts` calls a real model provider over the network. It is already gated behind
 * `LIVE_MODEL=1` plus credentials, but leaving it in the default run means a stray environment
 * variable could make `pnpm test` reach out. Excluding it here makes that impossible by
 * construction; run it deliberately with `LIVE_MODEL=1 vitest run live`.
 */
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/live.test.ts', '**/*.live.test.ts'],
  },
});
