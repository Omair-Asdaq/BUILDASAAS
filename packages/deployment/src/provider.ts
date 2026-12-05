import type { DeploymentEndpoint, DeploymentTarget, ReleaseIdentity } from './types.js';

/**
 * How the provider can return a target to a previous release.
 *
 * The distinction is not cosmetic (R25, Example 4): a `traffic-switch` puts traffic back on a running
 * previous release, while `redeploy-artifact` re-applies a previous immutable artifact — a *new*
 * deployment that happens to reach the old state. A subsystem that called both "rollback" would be
 * claiming an atomicity the second one does not have. `none` means the provider cannot do it at all,
 * and the subsystem refuses rather than pretending.
 */
export type RollbackCapability = 'traffic-switch' | 'redeploy-artifact' | 'none';

export interface ProviderCapabilities {
  rollback: RollbackCapability;
  /** Whether re-issuing the same deploy for the same target and release is safe (no second effect). */
  idempotentDeploy: boolean;
}

/**
 * Optional on a provider: why it cannot address `target`, or null when it can. A provider bound to one
 * stack (docker-compose) must say so, or every target would silently land on that one stack.
 */
export type TargetRefusal = (target: DeploymentTarget) => string | null;

export interface DeployRequest {
  deploymentId: string;
  target: DeploymentTarget;
  release: ReleaseIdentity;
}

export interface ProviderDeployment {
  providerDeploymentId: string;
  /** What the provider says is now in place. Verification compares this against what was requested. */
  release: ReleaseIdentity;
  /**
   * Where the provider observed the release answering, when it publishes one. Optional because a
   * mechanism may publish nothing (an artifact, a batch job); `undefined` is recorded as "no endpoint"
   * rather than as a default port.
   */
  endpoint?: DeploymentEndpoint;
}

/**
 * What a provider reports about a deployment it may or may not have performed. `unknown` is a real
 * answer — the provider was asked and does not know — and it is not the same as being unreachable,
 * which is an exception rather than an observation.
 */
export interface ProviderObservation {
  kind: 'running' | 'absent' | 'other-release' | 'unknown';
  providerDeploymentId: string | null;
  release: ReleaseIdentity | null;
  detail: string;
}

export interface ProviderHealth {
  /** Whether the provider is willing to call this release up. `unknown` is never `true`. */
  healthy: boolean;
  /**
   * The verdict in three states, not two. A container that is still booting (`starting`) is neither
   * healthy nor failed: it is not evidence that the deployment failed, so mapping it to
   * `healthy:false` and then to a `failed` verification would violate "unknown != failed". Callers
   * that care about the difference (verification) read `status`; `healthy` stays the coarse boolean.
   */
  status: 'healthy' | 'unhealthy' | 'unknown';
  detail: string;
}

/**
 * What to ask the provider about.
 *
 * `providerDeploymentId` may be `null` when the handle was lost with the response — which is exactly the
 * lost-acknowledgement case. It does **not** mean there is nothing to look at: the target can still be
 * asked what it is running, and that is how an unknown outcome gets resolved instead of being abandoned.
 */
export interface ObserveInput {
  target: DeploymentTarget;
  release: ReleaseIdentity;
  providerDeploymentId: string | null;
}

/**
 * The provider boundary — the only place that knows provider-specific syntax.
 *
 * It exists because this repository targets no single deployment mechanism: there is no Dockerfile, no
 * IaC, no CI deploy job, and no cloud SDK anywhere in it. The subsystem therefore states what it needs
 * from a deployment mechanism and lets a deployment supply one, rather than inventing a provider.
 */
export interface DeploymentProvider {
  /** See {@link TargetRefusal}. Absent means the provider can address any target it is given. */
  refuseTarget?: TargetRefusal;
  readonly name: string;
  capabilities(): ProviderCapabilities;
  /**
   * Ask the provider to put the release in place. Throws `ProviderRejection` when it definitely
   * refused; any other failure leaves the outcome unknown.
   */
  deploy(request: DeployRequest): Promise<ProviderDeployment>;
  observe(input: ObserveInput): Promise<ProviderObservation>;
  health(request: DeployRequest): Promise<ProviderHealth>;
  /** Only called when `capabilities().rollback !== 'none'`. */
  rollback(request: DeployRequest): Promise<ProviderDeployment>;
}
