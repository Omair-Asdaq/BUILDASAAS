import type { ReleasePlan } from '@buildasaas/operations';
import type { TrustLabel } from '@buildasaas/shared-types';

/** The release strategies the operations plan already names. Derived, so the two cannot drift. */
export type ReleaseStrategy = ReleasePlan['strategy'];

/**
 * The deployment domain model.
 *
 * It is deliberately *not* the run state model: a run's verdict (`succeeded | failed | unresolved`)
 * answers "did the work finish", while a deployment answers "what is running now". They are related by
 * correlation (`DeploymentRecord.runId`) and by the stage that carries the outcome, never by a second
 * global status — the run record stays the authority on the run (R60's lesson).
 */

export const ENVIRONMENTS = ['development', 'staging', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/**
 * The lifecycle. `requested`, `preparing`, `deploying`, `verifying`, `succeeded`, `failed`,
 * `rollback_pending`, `rolled_back` and `unresolved` are the states the work itself passes through.
 *
 * `blocked` and `rejected` exist because "refused, nothing happened" is not a failure and must not be
 * recorded as one: `rejected` is a refusal before any provider effect (no authority, or preflight
 * failed), and `blocked` is waiting on a human decision. Collapsing either into `failed` would assert
 * something untrue about the environment — the same mistake as reporting an unknown effect as failed.
 */
export const DEPLOYMENT_STATES = [
  'requested',
  'blocked',
  'rejected',
  'preparing',
  'deploying',
  'verifying',
  'succeeded',
  'failed',
  'rollback_pending',
  'rolled_back',
  'unresolved',
] as const;
export type DeploymentState = (typeof DEPLOYMENT_STATES)[number];

/**
 * States a deployment has **settled**: it will not change without a new request.
 *
 * `unresolved` is deliberately absent. For a *run*, `unresolved` is final because there is nobody left
 * to ask. A deployment has a provider, so an unknown outcome is a question that can still be answered —
 * making it terminal would strand exactly the case reconciliation exists for.
 */
export const SETTLED_DEPLOYMENT_STATES = [
  'rejected',
  'succeeded',
  'failed',
  'rolled_back',
] as const;
export type SettledDeploymentState = (typeof SETTLED_DEPLOYMENT_STATES)[number];

/** What the reconciler may write: a settled state, or the honest "not established yet". */
export type ReconciledDeploymentState = SettledDeploymentState | 'unresolved';

/**
 * States that occupy the deployment identity, so no second deployment of the same release runs
 * alongside them. `blocked` is included: a release waiting on a human should not be requested twice.
 */
export const IN_FLIGHT_DEPLOYMENT_STATES = [
  'requested',
  'blocked',
  'preparing',
  'deploying',
  'verifying',
  'rollback_pending',
] as const;

/**
 * States the reconciler may find abandoned: the in-flight ones minus `blocked`, plus `unresolved`.
 *
 * `blocked` is excluded because a deployment waiting on a human is waiting by design, so staleness
 * means nothing for it. `unresolved` is included because an unknown outcome is a question the provider
 * may now be able to answer — that is the whole reason the sweep exists.
 */
export const RECONCILABLE_DEPLOYMENT_STATES = [
  'requested',
  'preparing',
  'deploying',
  'verifying',
  'rollback_pending',
  'unresolved',
] as const;

/** What is being released into, not what is being released. */
export interface DeploymentTarget {
  projectId: string;
  environment: Environment;
  /** The application or service, e.g. `api`. */
  service: string;
}

/**
 * An immutable release. The `digest` is what makes it immutable, and preflight refuses a mutable
 * reference (`latest`, `main`, `HEAD`) instead of resolving one: resolving it would make the deployed
 * identity unknowable after the fact, which is precisely the evidence a deployment has to leave.
 */
export interface ReleaseIdentity {
  releaseId: string;
  artifactId: string;
  /** Content digest of the artifact (sha256 hex). */
  digest: string;
  /** An immutable origin: a commit SHA, an image digest, a build id. */
  source: string;
  /**
   * The Build subsystem's verification result, **consumed rather than re-run** (Phase 5). The
   * `reference` is what the audit records; this subsystem does not re-verify the build.
   */
  verification: { passed: boolean; reference: string };
}

/** The identity a deployment is unique by — the subsystem's own idempotency key. */
export interface DeploymentKey {
  projectId: string;
  environment: Environment;
  service: string;
  releaseId: string;
  digest: string;
}

export interface PreflightFinding {
  check: string;
  ok: boolean;
  detail: string;
}

export interface PreflightReport {
  ok: boolean;
  findings: PreflightFinding[];
}

/**
 * One verification check. `not-run` is a first-class outcome because a skip is not a pass: a check that
 * did not run must be visible in the record rather than implied to have succeeded (R51's lesson).
 */
export interface VerificationCheck {
  name: string;
  outcome: 'passed' | 'failed' | 'unknown' | 'not-run';
  detail: string;
}

export interface VerificationReport {
  outcome: 'verified' | 'failed' | 'unknown';
  checks: VerificationCheck[];
}

/** How a rollback actually returned the target to a previous release. */
export type RollbackMechanism = 'traffic-switch' | 'redeploy-artifact';

/**
 * Where the running release is reachable, recorded by the provider that put it there (migration
 * `0022_deployment_endpoint`).
 *
 * Loopback is not a default — it is the rule. A generated product is untrusted code, so the only address
 * this subsystem will record is `127.0.0.1`; a provider that observed anything else reports no endpoint
 * rather than publishing arbitrary model-written software on an interface. `null` on a record means the
 * mechanism publishes no port at all (the simulated provider, or a stack with nothing bound).
 */
export interface DeploymentEndpoint {
  host: '127.0.0.1';
  port: number;
}

export interface DeploymentRecord {
  deploymentId: string;
  /** The run this deployment was performed for, when it came through the orchestration path. */
  runId: string | null;
  target: DeploymentTarget;
  /** The release being put in place. For a rollback, this is the release being returned to. */
  release: ReleaseIdentity;
  /** How the release is being rolled out, from the release plan (R25). Recorded, not interpreted. */
  strategy: ReleaseStrategy | null;
  /** The deployment this one reverts, when it is a rollback. */
  rollbackOf: string | null;
  /** How the rollback was performed — never null once one has been, so a redeploy is not read as one. */
  mechanism: RollbackMechanism | null;
  state: DeploymentState;
  /** Why. Always present for a refusal or a terminal state. */
  reason: string | null;
  provider: string;
  /** The provider's own handle for the deployment. Persisted so reconciliation can ask about it. */
  providerDeploymentId: string | null;
  /**
   * Where the release answers, when the mechanism publishes a loopback port. Absent or `null` both read
   * as "no endpoint recorded" — the console's proxy reports the product unreachable rather than guessing
   * a port — and both are honest: a settleable deployment may be written by a mechanism that publishes
   * nothing.
   */
  endpoint?: DeploymentEndpoint | null;
  findings: PreflightFinding[];
  verification: VerificationReport | null;
  createdAt: string;
  updatedAt: string;
}

/** The mutable part of a record. */
export interface DeploymentPatch {
  state?: DeploymentState;
  reason?: string | null;
  providerDeploymentId?: string | null;
  mechanism?: RollbackMechanism | null;
  endpoint?: DeploymentEndpoint | null;
  findings?: PreflightFinding[];
  verification?: VerificationReport | null;
}

/**
 * The persistence port. Structural, like `RunStore` in `@buildasaas/runtime`: `PostgresDeploymentStore`
 * in `@buildasaas/memory` satisfies it without this package importing that one, so there is no cycle
 * and the conformance is checked where both are constructed.
 */
export interface DeploymentStore {
  /** Written **before** any provider call, so a deployment lost in flight leaves a trace (R55's rule). */
  create(record: DeploymentRecord): Promise<void>;
  update(deploymentId: string, patch: DeploymentPatch): Promise<void>;
  /** A project may only read its own deployments. Omit `projectId` only from the reconciliation sweep. */
  get(deploymentId: string, projectId?: string): Promise<DeploymentRecord | null>;
  /**
   * The most recent deployment recorded for this identity. This is what makes a redelivered job
   * reconcile instead of deploying twice.
   */
  findByKey(key: DeploymentKey): Promise<DeploymentRecord | null>;
  listUnfinished(olderThanMs: number): Promise<DeploymentRecord[]>;
  /**
   * The youngest `succeeded` deployment of a project, or null. The console's `/apps/<id>/` proxy resolves
   * through this and nothing else: a project with no settled success has nothing to serve, and a port is
   * never guessed.
   */
  latestServing(projectId: string): Promise<DeploymentRecord | null>;
  /**
   * The reconciler's verdict. Returns false when the deployment had already **settled**, so a settled
   * record is never overwritten — while an `unresolved` one may be, because new evidence changed the
   * question's answer.
   */
  resolve(deploymentId: string, state: ReconciledDeploymentState, reason: string): Promise<boolean>;
}

/** Resolves a provenance record's taint. Structural: `PostgresProvenanceStore` satisfies it. */
export type ProvenanceResolver = (provenanceId: string) => Promise<TrustLabel | null>;

/** A request to put an immutable release into a target environment. */
export interface DeploymentRequest {
  actor: string;
  /** The run this belongs to, when it is part of one. Recorded for audit correlation. */
  runId?: string;
  target: DeploymentTarget;
  release: ReleaseIdentity;
  strategy?: ReleaseStrategy;
  /** A *claim*, substantiated by the caller's provenance — the same rule as every other boundary. */
  trustLabel?: TrustLabel;
  provenanceId?: string;
  /**
   * Set only for a rollback: the deployment being reverted. There is deliberately no `approvedBy`
   * field — an approval is looked up from the approval system's own records (the A1 rule), never
   * declared by the request.
   */
  rollbackOf?: string;
}

/** A rollback request: a deployment whose release is the previous known-good one. */
export interface RollbackRequest extends DeploymentRequest {
  rollbackOf: string;
}
