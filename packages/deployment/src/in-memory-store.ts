import {
  IN_FLIGHT_DEPLOYMENT_STATES,
  RECONCILABLE_DEPLOYMENT_STATES,
  SETTLED_DEPLOYMENT_STATES,
} from './types.js';
import type {
  DeploymentKey,
  DeploymentPatch,
  DeploymentRecord,
  DeploymentStore,
  ReconciledDeploymentState,
} from './types.js';

/**
 * In-memory `DeploymentStore`, for dry runs and tests — the counterpart of `InMemoryRunStore`.
 *
 * It implements the same rules as the Postgres store, including the ones that carry meaning rather
 * than bookkeeping: `listUnfinished` excludes `blocked` (a deployment waiting on a human is not
 * abandoned) and includes `unresolved` (an unknown outcome can still be settled), `resolve` refuses
 * to overwrite a settled state, and `create` enforces the **same one-in-flight-per-identity
 * invariant** the Postgres in-flight index does — so the race the service relies on is testable here
 * and not only against a real database.
 *
 * Records are deep-copied in and out (`structuredClone`): a shallow spread would share `target`,
 * `release`, `findings` and `verification` with the caller, so a mutation of a returned record could
 * silently rewrite the store — and the conformance claim above would be false.
 *
 * Methods are not `async`: they return promises explicitly, like `InMemoryEventSink` and
 * `InMemoryEffectLedger`, so there is no `await` to imply.
 */
export class InMemoryDeploymentStore implements DeploymentStore {
  private readonly records = new Map<string, DeploymentRecord>();
  private readonly clock: () => number;
  /** Insertion order per deployment id, a monotonic tie-breaker for `findByKey`. */
  private readonly sequence = new Map<string, number>();
  private nextSequence = 0;

  constructor(clock: () => number = () => Date.now()) {
    this.clock = clock;
  }

  create(record: DeploymentRecord): Promise<void> {
    // The same invariant as the Postgres in-flight identity index: at most one in-flight deployment
    // per (project, environment, service, releaseId, digest). Rejecting here — rather than letting the
    // second write win — is what lets the service's race handling be exercised against this store.
    for (const existing of this.records.values()) {
      if (sameIdentity(existing, record) && isInFlight(existing.state)) {
        return Promise.reject(
          new Error(
            `a deployment for this identity is already in flight ('${existing.state}', ${existing.deploymentId})`,
          ),
        );
      }
    }
    this.records.set(record.deploymentId, structuredClone(record));
    this.sequence.set(record.deploymentId, this.nextSequence);
    this.nextSequence += 1;
    return Promise.resolve();
  }

  update(deploymentId: string, patch: DeploymentPatch): Promise<void> {
    const existing = this.records.get(deploymentId);
    if (existing === undefined) {
      return Promise.resolve();
    }
    const updated: DeploymentRecord = { ...structuredClone(existing), ...patch };
    updated.updatedAt = new Date(this.clock()).toISOString();
    this.records.set(deploymentId, updated);
    return Promise.resolve();
  }

  get(deploymentId: string, projectId?: string): Promise<DeploymentRecord | null> {
    const record = this.records.get(deploymentId);
    if (record === undefined) {
      return Promise.resolve(null);
    }
    if (projectId !== undefined && record.target.projectId !== projectId) {
      return Promise.resolve(null);
    }
    return Promise.resolve(structuredClone(record));
  }

  findByKey(key: DeploymentKey): Promise<DeploymentRecord | null> {
    const matching = [...this.records.values()]
      .filter(
        (record) =>
          record.target.projectId === key.projectId &&
          record.target.environment === key.environment &&
          record.target.service === key.service &&
          record.release.releaseId === key.releaseId &&
          record.release.digest === key.digest,
      )
      // Newest first by `createdAt`; the sequence breaks ties so a fixed test clock returns the most
      // recently written record, not the oldest one.
      .sort((left, right) => {
        const byTime = Date.parse(right.createdAt) - Date.parse(left.createdAt);
        if (byTime !== 0) {
          return byTime;
        }
        return (this.sequence.get(right.deploymentId) ?? 0) - (this.sequence.get(left.deploymentId) ?? 0);
      });
    const found = matching[0];
    return Promise.resolve(found === undefined ? null : structuredClone(found));
  }

  listUnfinished(olderThanMs: number): Promise<DeploymentRecord[]> {
    const cutoff = this.clock() - olderThanMs;
    const records = [...this.records.values()]
      .filter(
        (record) =>
          (RECONCILABLE_DEPLOYMENT_STATES as readonly string[]).includes(record.state) &&
          Date.parse(record.createdAt) < cutoff,
      )
      .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
      .map((record) => structuredClone(record));
    return Promise.resolve(records);
  }

  /** The same rule the Postgres query encodes: the newest `succeeded` record of a project. */
  latestServing(projectId: string): Promise<DeploymentRecord | null> {
    const matching = [...this.records.values()]
      .filter(
        (record) => record.target.projectId === projectId && record.state === 'succeeded',
      )
      .sort((left, right) => {
        const byTime = Date.parse(right.createdAt) - Date.parse(left.createdAt);
        if (byTime !== 0) {
          return byTime;
        }
        return (this.sequence.get(right.deploymentId) ?? 0) - (this.sequence.get(left.deploymentId) ?? 0);
      });
    const found = matching[0];
    return Promise.resolve(found === undefined ? null : structuredClone(found));
  }

  resolve(
    deploymentId: string,
    state: ReconciledDeploymentState,
    reason: string,
  ): Promise<boolean> {
    const record = this.records.get(deploymentId);
    if (record === undefined) {
      return Promise.resolve(false);
    }
    // Already in the target state: a sweep that re-runs must not re-write it (or re-fire `onResolved`).
    // `unresolved` is not settled, so this equality — not `isSettled` — is what stops an every-sweep
    // rewrite when the provider keeps answering "unknown".
    if (record.state === state) {
      return Promise.resolve(false);
    }
    if (this.isSettled(record)) {
      return Promise.resolve(false);
    }
    this.records.set(deploymentId, {
      ...structuredClone(record),
      state,
      reason,
      updatedAt: new Date(this.clock()).toISOString(),
    });
    return Promise.resolve(true);
  }

  /** Every record, for assertions. Not part of the port: the sweep and the service never need it. */
  all(): DeploymentRecord[] {
    return [...this.records.values()].map((record) => structuredClone(record));
  }

  /** Settled records are final; an `unresolved` one may still be resolved by later evidence. */
  private isSettled(record: DeploymentRecord): boolean {
    return (SETTLED_DEPLOYMENT_STATES as readonly string[]).includes(record.state);
  }
}

function isInFlight(state: DeploymentRecord['state']): boolean {
  return (IN_FLIGHT_DEPLOYMENT_STATES as readonly string[]).includes(state);
}

function sameIdentity(left: DeploymentRecord, right: DeploymentRecord): boolean {
  return (
    left.target.projectId === right.target.projectId &&
    left.target.environment === right.target.environment &&
    left.target.service === right.target.service &&
    left.release.releaseId === right.release.releaseId &&
    left.release.digest === right.release.digest
  );
}
