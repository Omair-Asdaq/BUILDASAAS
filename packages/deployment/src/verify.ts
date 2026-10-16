import type {
  DeploymentTarget,
  ReleaseIdentity,
  VerificationCheck,
  VerificationReport,
} from './types.js';
import type { DeploymentProvider } from './provider.js';

/**
 * The smallest meaningful behavioural check the deployment can actually run.
 *
 * Injected rather than built in, because this repository has no application to smoke-test: there are
 * no health endpoints in it (the `/healthz` strings in generated product data are descriptions, not
 * routes). A deployment supplies the check that proves the property its release is supposed to
 * establish; without one the check is recorded `not-run` and is **not** counted as passing.
 */
export interface SmokeCheck {
  name: string;
  run(input: {
    target: DeploymentTarget;
    release: ReleaseIdentity;
    providerDeploymentId: string;
  }): Promise<{ passed: boolean; detail: string }>;
}

export interface VerifyInput {
  target: DeploymentTarget;
  release: ReleaseIdentity;
  providerDeploymentId: string;
}

/**
 * Phase 8: establish the deployment from the **actual environment**, not from the exit code of the
 * command that asked for it.
 *
 * Three checks, in increasing strength:
 *  1. **Identity** — the provider reports the expected release digest as running. This is the check
 *     that makes "deployed" mean something: a deployment that succeeded on paper but left a different
 *     artifact running has not deployed what was asked for.
 *  2. **Availability** — the provider reports the release healthy.
 *  3. **Behaviour** — the supplied smoke check, when there is one.
 *
 * A check that throws is `unknown`, never `failed`: not being able to ask is not evidence that the
 * answer is no.
 */
export async function verifyDeployment(
  provider: Pick<DeploymentProvider, 'observe' | 'health'>,
  input: VerifyInput,
  smoke?: SmokeCheck,
): Promise<VerificationReport> {
  const checks: VerificationCheck[] = [];

  try {
    const observed = await provider.observe({
      target: input.target,
      release: input.release,
      providerDeploymentId: input.providerDeploymentId,
    });
    if (observed.kind === 'running' && observed.release?.digest === input.release.digest) {
      checks.push({
        name: 'identity',
        outcome: 'passed',
        detail: `the target is running ${input.release.releaseId} (${input.release.digest})`,
      });
    } else if (observed.kind === 'running' || observed.kind === 'other-release') {
      checks.push({
        name: 'identity',
        outcome: 'failed',
        detail: `the target is running a different release: ${observed.detail}`,
      });
    } else if (observed.kind === 'absent') {
      checks.push({
        name: 'identity',
        outcome: 'failed',
        detail: `the provider reports no such deployment: ${observed.detail}`,
      });
    } else {
      checks.push({
        name: 'identity',
        outcome: 'unknown',
        detail: `the provider could not report what is running: ${observed.detail}`,
      });
    }
  } catch (error) {
    checks.push({
      name: 'identity',
      outcome: 'unknown',
      detail: `the provider could not be asked what is running: ${describe(error)}`,
    });
  }

  try {
    const health = await provider.health({
      deploymentId: input.providerDeploymentId,
      target: input.target,
      release: input.release,
    });
    checks.push({
      name: 'health',
      // `unknown` (e.g. a container still starting) is not a failure: a healthcheck that has not
      // reported yet is not evidence that the release is unhealthy, so it must not read `failed`.
      outcome: health.status === 'unknown' ? 'unknown' : health.healthy ? 'passed' : 'failed',
      detail: health.detail,
    });
  } catch (error) {
    checks.push({
      name: 'health',
      outcome: 'unknown',
      detail: `the health check could not be performed: ${describe(error)}`,
    });
  }

  if (smoke === undefined) {
    // Recorded, not omitted: a missing check must be visible in the record (R51 — a skip is not a pass).
    // In production a skip is also not a pass for the verdict: behaviour that was never checked cannot
    // be called verified there, so the check reads `unknown` and the deployment `unresolved` until a
    // smoke check is configured. Lower environments record the gap without blocking on it.
    const required = input.target.environment === 'production';
    checks.push({
      name: 'smoke',
      outcome: required ? 'unknown' : 'not-run',
      detail: required
        ? 'production requires a smoke check and none is configured, so behaviour was not verified'
        : 'no smoke check is configured for this deployment, so behaviour was not verified',
    });
  } else {
    try {
      const result = await smoke.run({
        target: input.target,
        release: input.release,
        providerDeploymentId: input.providerDeploymentId,
      });
      checks.push({
        name: smoke.name,
        outcome: result.passed ? 'passed' : 'failed',
        detail: result.detail,
      });
    } catch (error) {
      checks.push({
        name: smoke.name,
        outcome: 'unknown',
        detail: `the smoke check could not be completed: ${describe(error)}`,
      });
    }
  }

  // A definite negative outranks an unknown: if something we could ask said no, the deployment did not
  // reach the state it was supposed to, whatever we could not ask about.
  const outcome: VerificationReport['outcome'] = checks.some((check) => check.outcome === 'failed')
    ? 'failed'
    : checks.some((check) => check.outcome === 'unknown')
      ? 'unknown'
      : 'verified';

  return { outcome, checks };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
