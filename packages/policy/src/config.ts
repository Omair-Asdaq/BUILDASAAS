import { PolicyEngine } from './engine.js';
import type { PolicyEngineOptions } from './engine.js';

/**
 * The action allowlist, from `POLICY_ALLOWED_ACTIONS` (comma-separated).
 *
 * Empty by default, and that is the point: deny-by-default is the property that must survive a
 * misconfigured boot. Relaxing it is a deployment's explicit decision, never a default it inherits.
 */
export function loadPolicyEngine(
  env: NodeJS.ProcessEnv = process.env,
  runtime: Pick<PolicyEngineOptions, 'liveKillSwitches' | 'sink'> = {},
): PolicyEngine {
  const raw = (env.POLICY_ALLOWED_ACTIONS ?? '').trim();
  const allowedActions =
    raw === ''
      ? []
      : raw
          .split(',')
          .map((action) => action.trim())
          .filter((action) => action !== '');
  return new PolicyEngine({ allowedActions, ...runtime });
}
