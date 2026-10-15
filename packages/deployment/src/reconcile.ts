import type { DeploymentProvider, ProviderObservation } from './provider.js';
import type { DeploymentRecord, DeploymentState, ReconciledDeploymentState } from './types.js';

/**
 * What the reconciler decided about one deployment, and what it could not decide yet.
 *
 * It never re-deploys. Recovery's job is to reach a truthful state, not to attempt the work again: the
 * deployment record is what prevents a second effect, and re-running is exactly what it exists to stop.
 */
export interface DeploymentReconciliationFinding {
  deploymentId: string;
  previousState: DeploymentState;
  ageMs: number;
  resolvedState: ReconciledDeploymentState;
  providerDeploymentId: string | null;
  reason: string;
}

/**
 * A deployment the reconciler could not resolve **yet**.
 *
 * This is the one place the deployment reconciler deliberately differs from the run reconciler. A run
 * has nobody to ask, so it resolves to `unresolved`. A deployment does have somebody to ask — the
 * provider — so an unreachable provider leaves the record alone and the next sweep asks again. Writing
 * `unresolved` because the network was down would be recording an absence of information as a verdict.
 */
export interface DeferredDeployment {
  deploymentId: string;
  previousState: DeploymentState;
  ageMs: number;
  reason: string;
}

export interface DeploymentReconciliationReport {
  scanned: number;
  resolved: DeploymentReconciliationFinding[];
  deferred: DeferredDeployment[];
}

/** The slice of the store the reconciler needs, so a fake can drive it in tests. */
export interface ReconcilableDeploymentStore {
  listUnfinished(olderThanMs: number): Promise<DeploymentRecord[]>;
  resolve(deploymentId: string, state: ReconciledDeploymentState, reason: string): Promise<boolean>;
}

export interface DeploymentReconcileOptions {
  store: ReconcilableDeploymentStore;
  provider: Pick<DeploymentProvider, 'observe'>;
  /** How long a deployment may sit unfinished before the sweep treats it as abandoned. */
  staleAfterMs: number;
  now?: () => number;
  onResolved?: (finding: DeploymentReconciliationFinding) => Promise<void>;
}

/**
 * Phase 9: ask the provider what is *actually* there, and resolve the record from the answer.
 *
 * The matrix, which is the whole point of having one:
 *  - the record never left this side (`requested`/`preparing`) → the effect was never issued, so it
 *    certainly did not happen: `failed`.
 *  - the provider says it is running **the expected digest** → `succeeded`. That is an identity check by
 *    observation, not a guess: the provider is attesting to what it has. It works with or without a
 *    recorded handle, which is what makes a lost acknowledgement recoverable.
 *  - the provider says it is running *something else*, or reports no such deployment → `failed`. The
 *    deployment did not take effect; that is a confirmed negative, not an unknown.
 *  - the provider answers "I don't know" → `unresolved`. It answered, and the answer is that the state
 *    cannot be established. The record stays reconcilable, so a later sweep may still settle it.
 *  - the provider cannot be reached → deferred, not resolved. Asking again may work.
 */
export async function reconcileDeployments(
  options: DeploymentReconcileOptions,
): Promise<DeploymentReconciliationReport> {
  const now = options.now?.() ?? Date.now();
  const unfinished = await options.store.listUnfinished(options.staleAfterMs);
  const resolved: DeploymentReconciliationFinding[] = [];
  const deferred: DeferredDeployment[] = [];

  for (const record of unfinished) {
    const ageMs = now - Date.parse(record.createdAt);

    // Only one case can be settled without asking: a record that never left this side. `requested` and
    // `preparing` precede every provider call, so no effect was issued and the deployment certainly did
    // not happen. Every other state — including `unresolved` with no handle, which is the lost
    // acknowledgement — is a question the provider can still answer.
    if (
      record.providerDeploymentId === null &&
      (record.state === 'requested' || record.state === 'preparing')
    ) {
      const reason = 'the deployment never reached the provider, so no effect was issued';
      if (await options.store.resolve(record.deploymentId, 'failed', reason)) {
        const finding = findingOf(record, ageMs, 'failed', reason);
        resolved.push(finding);
        await options.onResolved?.(finding);
      }
      continue;
    }

    let observation: ProviderObservation;
    try {
      observation = await options.provider.observe({
        target: record.target,
        release: record.release,
        providerDeploymentId: record.providerDeploymentId,
      });
    } catch (error) {
      deferred.push({
        deploymentId: record.deploymentId,
        previousState: record.state,
        ageMs,
        reason: `the provider could not be reached: ${describe(error)}`,
      });
      continue;
    }

    const { state, reason } = interpret(record, observation);
    if (await options.store.resolve(record.deploymentId, state, reason)) {
      const finding = findingOf(record, ageMs, state, reason);
      resolved.push(finding);
      await options.onResolved?.(finding);
    }
  }

  return { scanned: unfinished.length, resolved, deferred };
}

function interpret(
  record: DeploymentRecord,
  observation: ProviderObservation,
): { state: ReconciledDeploymentState; reason: string } {
  switch (observation.kind) {
    case 'running':
      if (observation.release?.digest !== record.release.digest) {
        return {
          state: 'failed',
          reason: `the target is running a different release, so this deployment did not take effect: ${observation.detail}`,
        };
      }
      // The expected release is running. For a rollback (`rollbackOf !== null`) that means the
      // rollback took effect — the same mapping the service uses — so it reconciles to `rolled_back`,
      // not `succeeded`. A stale `rollback_pending` record that only ever resolved to `succeeded`
      // would misreport every rollback this sweep recovered.
      return record.rollbackOf !== null
        ? {
            state: 'rolled_back',
            reason: `the provider reports the rollback target ${record.release.releaseId} running (${observation.detail})`,
          }
        : {
            state: 'succeeded',
            reason: `the provider reports ${record.release.releaseId} running (${observation.detail})`,
          };
    case 'other-release':
      return {
        state: 'failed',
        reason: `the target is running a different release, so this deployment did not take effect: ${observation.detail}`,
      };
    case 'absent':
      return {
        state: 'failed',
        reason: `the provider reports no such deployment, so the effect did not happen: ${observation.detail}`,
      };
    case 'unknown':
      return {
        state: 'unresolved',
        reason: `the provider was asked and cannot establish the state: ${observation.detail}`,
      };
  }
}

function findingOf(
  record: DeploymentRecord,
  ageMs: number,
  resolvedState: ReconciledDeploymentState,
  reason: string,
): DeploymentReconciliationFinding {
  return {
    deploymentId: record.deploymentId,
    previousState: record.state,
    ageMs,
    resolvedState,
    providerDeploymentId: record.providerDeploymentId,
    reason,
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
