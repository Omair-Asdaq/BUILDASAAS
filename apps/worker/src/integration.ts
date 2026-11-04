/**
 * The gate for this package's `*.integration.test.ts` suites.
 *
 * They need real Postgres and/or Redis. A bare `pnpm test` without those services must not fail, but a
 * skip that reads exactly like a pass is the failure methodology M18 names. So the intent to run them
 * is made **explicit**: `BUILDASAAS_INTEGRATION_TESTS=1`, which `verify:db` sets for every gated suite.
 * With the opt-in present and a service missing, `integrationGate` throws — a loud failure, not a
 * silent skip. Without the opt-in the suite skips, but a warning names the missing service so the skip
 * is never mute.
 */
export const INTEGRATION_OPT_IN = 'BUILDASAAS_INTEGRATION_TESTS';
export { assertDisposableDbTarget as assertDisposableEpochTarget } from '../../../scripts/verify-target.mjs';
export { assertDisposableRedisTarget } from '../../../scripts/verify-target.mjs';

export interface IntegrationGate {
  enabled: boolean;
  reason: string;
}

export function integrationGate(required: readonly string[]): IntegrationGate {
  if ((process.env[INTEGRATION_OPT_IN] ?? '').trim() !== '1') {
    const reason = `${INTEGRATION_OPT_IN}=1 not set`;
    console.warn(`integration suite skipped — ${reason}; use isolated test services before opting in`);
    return { enabled: false, reason };
  }
  const missing = required.filter((name) => (process.env[name] ?? '').trim() === '');
  if (missing.length === 0) {
    return { enabled: true, reason: 'services configured' };
  }
  throw new Error(
    `${INTEGRATION_OPT_IN}=1 requires ${missing.join(', ')}: a gated suite must run, not skip (M18)`,
  );
}
