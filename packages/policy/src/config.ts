import { PolicyEngine } from './engine.js';
import type { PolicyEngineOptions } from './engine.js';
import { APPROVAL_THRESHOLDS } from './types.js';
import type { ApprovalThreshold } from './types.js';

/**
 * The action allowlist, from `POLICY_ALLOWED_ACTIONS` (comma-separated).
 *
 * Empty by default, and that is the point: deny-by-default is the property that must survive a
 * misconfigured boot. Relaxing it is a deployment's explicit decision, never a default it inherits.
 */
export function loadPolicyEngine(
  env: NodeJS.ProcessEnv = process.env,
  runtime: Pick<PolicyEngineOptions, 'liveKillSwitches'> = {},
): PolicyEngine {
  const raw = (env.POLICY_ALLOWED_ACTIONS ?? '').trim();
  const allowedActions =
    raw === ''
      ? []
      : raw
          .split(',')
          .map((action) => action.trim())
          .filter((action) => action !== '');
  const threshold = (env.POLICY_APPROVAL_THRESHOLD ?? '').trim();
  if (threshold !== '' && !(APPROVAL_THRESHOLDS as readonly string[]).includes(threshold)) {
    // A misspelt threshold must not boot as "no threshold": that would relax a control the operator asked for.
    throw new Error(
      `POLICY_APPROVAL_THRESHOLD must be one of ${APPROVAL_THRESHOLDS.join(', ')} (got '${threshold}')`,
    );
  }
  return new PolicyEngine({
    allowedActions,
    ...(threshold === '' ? {} : { approvalThreshold: threshold as ApprovalThreshold }),
    ...runtime,
  });
}
