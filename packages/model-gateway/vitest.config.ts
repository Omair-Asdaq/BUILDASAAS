import { configDefaults, defineConfig } from 'vitest/config';

/**
 * `live.test.ts` calls a real model provider over the network. It is already gated behind
 * `LIVE_MODEL=1` plus credentials, but leaving it in the default run means a stray environment
 * variable could make `pnpm test` reach out. It is excluded unless `LIVE_MODEL=1` is set, so the
 * default run can never reach out; run it deliberately with `LIVE_MODEL=1 vitest run live`.
 */
const live = process.env.LIVE_MODEL === '1';

export default defineConfig({
  test: {
    exclude: live
      ? [...configDefaults.exclude]
      : [...configDefaults.exclude, '**/live.test.ts', '**/*.live.test.ts'],
  },
});
