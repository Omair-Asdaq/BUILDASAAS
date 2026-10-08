import { RECONCILABLE_DEPLOYMENT_STATES, SETTLED_DEPLOYMENT_STATES } from './types.js';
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
 * It implements the same rules as the Postgres store, including the two that carry meaning rather than
 * bookkeeping: `listUnfinished` excludes `blocked` (a deployment waiting on a human is not abandoned)
 * and includes `unresolved` (an unknown outcome can still be settled), and `resolve` refuses to
 * overwrite a settled state.
 *
 * Methods are not `async`: they return promises explicitly, like `InMemoryEventSink` and
 * `InMemoryEffectLedger`, so there is no `await` to imply.
 */
export class InMemoryDeploymentStore implements DeploymentStore {
  private readonly records = new Map<string, DeploymentRecord>();
  private readonly clock: () => number;

  constructor(clock: () => number = () => Date.now()) {
    this.clock = clock;
  }

  create(record: DeploymentRecord): Promise<void> {
    this.records.set(record.deploymentId, { ...record });
    return Promise.resolve();
  }

  update(deploymentId: string, patch: DeploymentPatch): Promise<void> {
    const existing = this.records.get(deploymentId);
    if (existing === undefined) {
      return Promise.resolve();
    }
    const updated: DeploymentRecord = { ...existing, ...patch };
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
    return Promise.resolve({ ...record });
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
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
    return Promise.resolve(matching[0] ?? null);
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
      .map((record) => ({ ...record }));
    return Promise.resolve(records);
  }

  resolve(
    deploymentId: string,
    state: ReconciledDeploymentState,
    reason: string,
  ): Promise<boolean> {
    const record = this.records.get(deploymentId);
    if (record === undefined || this.isSettled(record)) {
      return Promise.resolve(false);
    }
    this.records.set(deploymentId, {
      ...record,
      state,
      reason,
      updatedAt: new Date(this.clock()).toISOString(),
    });
    return Promise.resolve(true);
  }

  /** Every record, for assertions. Not part of the port: the sweep and the service never need it. */
  all(): DeploymentRecord[] {
    return [...this.records.values()].map((record) => ({ ...record }));
  }

  /** Settled records are final; an `unresolved` one may still be resolved by later evidence. */
  private isSettled(record: DeploymentRecord): boolean {
    return (SETTLED_DEPLOYMENT_STATES as readonly string[]).includes(record.state);
  }
}
