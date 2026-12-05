import type { Pool } from 'pg';

/**
 * Persisted deployment state (migration `0013_deployment`).
 *
 * `unresolved` is not a failure: it means the deployment did not reach a state the system can attest
 * to — the provider never answered, or it answered that it does not know. `rejected` and `blocked` are
 * refusals rather than failures: nothing was attempted, or a human has not decided yet.
 */
export type PersistedDeploymentState =
  | 'requested'
  | 'blocked'
  | 'rejected'
  | 'preparing'
  | 'deploying'
  | 'verifying'
  | 'succeeded'
  | 'failed'
  | 'rollback_pending'
  | 'rolled_back'
  | 'unresolved';

/**
 * The states a deployment **settles** in. `unresolved` is deliberately absent: a deployment's unknown
 * outcome is a question its provider can still answer, so the reconciler may revisit it.
 */
export type PersistedSettledDeploymentState = 'rejected' | 'succeeded' | 'failed' | 'rolled_back';

/** What the reconciler may write: a settled state, or the honest "not established yet". */
export type PersistedReconciledDeploymentState = PersistedSettledDeploymentState | 'unresolved';

export type PersistedReleaseStrategy = 'canary' | 'blue-green' | 'rolling' | 'flagged';
export type PersistedRollbackMechanism = 'traffic-switch' | 'redeploy-artifact';
export type PersistedEnvironment = 'development' | 'staging' | 'production';

export interface PersistedDeploymentTarget {
  projectId: string;
  environment: PersistedEnvironment;
  service: string;
}

/**
 * Where a deployed product answers (migration `0022_deployment_endpoint`). Loopback only: a generated
 * product is untrusted code, so an address on any other interface is not a fact this store will hold.
 */
export interface PersistedDeploymentEndpoint {
  host: '127.0.0.1';
  port: number;
}

export interface PersistedReleaseIdentity {
  releaseId: string;
  artifactId: string;
  digest: string;
  source: string;
  verification: { passed: boolean; reference: string };
}

export interface PersistedDeploymentFinding {
  check: string;
  ok: boolean;
  detail: string;
}

export interface PersistedVerificationCheck {
  name: string;
  outcome: 'passed' | 'failed' | 'unknown' | 'not-run';
  detail: string;
}

export interface PersistedVerificationReport {
  outcome: 'verified' | 'failed' | 'unknown';
  checks: PersistedVerificationCheck[];
}

/**
 * The row as this package stores it. Declared here rather than imported from `@buildasaas/deployment`,
 * and structurally identical to that package's `DeploymentRecord`, exactly as `PostgresRunStore` is to
 * `RunStore`: the consumer owns the interface, this package owns the storage, and neither depends on
 * the other. The conformance is checked where both are constructed.
 */
export interface DeploymentRecordData {
  deploymentId: string;
  runId: string | null;
  target: PersistedDeploymentTarget;
  release: PersistedReleaseIdentity;
  strategy: PersistedReleaseStrategy | null;
  rollbackOf: string | null;
  mechanism: PersistedRollbackMechanism | null;
  state: PersistedDeploymentState;
  reason: string | null;
  provider: string;
  providerDeploymentId: string | null;
  /**
   * Where the release answers, recorded by the provider. Absent and `null` both read as "no endpoint":
   * the mechanism publishes no port, so the console's proxy reports the product unreachable.
   */
  endpoint?: PersistedDeploymentEndpoint | null;
  findings: PersistedDeploymentFinding[];
  verification: PersistedVerificationReport | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeploymentKeyData {
  projectId: string;
  environment: PersistedEnvironment;
  service: string;
  releaseId: string;
  digest: string;
}

export interface DeploymentPatchData {
  state?: PersistedDeploymentState;
  reason?: string | null;
  providerDeploymentId?: string | null;
  mechanism?: PersistedRollbackMechanism | null;
  endpoint?: PersistedDeploymentEndpoint | null;
  findings?: PersistedDeploymentFinding[];
  verification?: PersistedVerificationReport | null;
}

interface DeploymentRow {
  id: string;
  run_id: string | null;
  project_id: string;
  environment: PersistedEnvironment;
  service: string;
  release_id: string;
  artifact_id: string;
  digest: string;
  source: string;
  release_verified: boolean;
  verification_ref: string | null;
  strategy: string | null;
  rollback_of: string | null;
  mechanism: PersistedRollbackMechanism | null;
  state: PersistedDeploymentState;
  reason: string | null;
  provider: string;
  provider_deployment_id: string | null;
  endpoint_host: string | null;
  endpoint_port: number | null;
  findings: PersistedDeploymentFinding[] | string;
  verification: PersistedVerificationReport | string | null;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `id, run_id, project_id, environment, service, release_id, artifact_id, digest, source,
  release_verified, verification_ref, strategy, rollback_of, mechanism, state, reason, provider,
  provider_deployment_id, endpoint_host, endpoint_port, findings, verification, created_at, updated_at`;

const STRATEGIES: readonly string[] = ['canary', 'blue-green', 'rolling', 'flagged'];
const ENVIRONMENTS: readonly string[] = ['development', 'staging', 'production'];
const MECHANISMS: readonly string[] = ['traffic-switch', 'redeploy-artifact'];
const STATES: readonly string[] = [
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
];

/** jsonb arrives as a parsed value or a string depending on the driver path; both are handled. */
function asJson<T>(value: T | string): T {
  return typeof value === 'string' ? (JSON.parse(value) as T) : value;
}

function asStrategy(value: string | null): PersistedReleaseStrategy | null {
  return value !== null && STRATEGIES.includes(value) ? (value as PersistedReleaseStrategy) : null;
}

/** Nullable whitelist: unknown values collapse to `null` (the value is optional on the record). */
function asMechanism(value: string | null): PersistedRollbackMechanism | null {
  return value !== null && MECHANISMS.includes(value) ? (value as PersistedRollbackMechanism) : null;
}

/**
 * Non-nullable whitelists. A `text` column has no compile-time type, so a value written by an older
 * build (or a manual edit) could be anything; the read validates against the union and fails closed
 * rather than handing an unsound value to a consumer that trusts the type.
 */
function asState(value: string): PersistedDeploymentState {
  if (!STATES.includes(value)) {
    throw new Error(`deployment: unknown state '${value}' read from the database`);
  }
  return value as PersistedDeploymentState;
}

function asEnvironment(value: string): PersistedEnvironment {
  if (!ENVIRONMENTS.includes(value)) {
    throw new Error(`deployment: unknown environment '${value}' read from the database`);
  }
  return value as PersistedEnvironment;
}

/**
 * The recorded endpoint, or null. A host other than loopback is not something this store will serve,
 * because the only address the subsystem will publish a generated product on is `127.0.0.1`.
 */
function asEndpoint(host: string | null, port: number | null): PersistedDeploymentEndpoint | null {
  if (host !== '127.0.0.1' || port === null || port < 1 || port > 65_535) {
    return null;
  }
  return { host: '127.0.0.1', port };
}

function toRecord(row: DeploymentRow): DeploymentRecordData {
  return {
    deploymentId: row.id,
    runId: row.run_id,
    target: {
      projectId: row.project_id,
      environment: asEnvironment(row.environment),
      service: row.service,
    },
    release: {
      releaseId: row.release_id,
      artifactId: row.artifact_id,
      digest: row.digest,
      source: row.source,
      verification: { passed: row.release_verified, reference: row.verification_ref ?? '' },
    },
    strategy: asStrategy(row.strategy),
    rollbackOf: row.rollback_of,
    mechanism: asMechanism(row.mechanism),
    state: asState(row.state),
    reason: row.reason,
    provider: row.provider,
    providerDeploymentId: row.provider_deployment_id,
    endpoint: asEndpoint(row.endpoint_host, row.endpoint_port),
    findings: asJson<PersistedDeploymentFinding[]>(row.findings),
    verification:
      row.verification === null ? null : asJson<PersistedVerificationReport>(row.verification),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/**
 * The deployment record (migration `0013_deployment`). It satisfies `DeploymentStore` in
 * `@buildasaas/deployment` structurally, the same way `PostgresRunStore` satisfies `RunStore`.
 */
export class PostgresDeploymentStore {
  constructor(private readonly pool: Pool) {}

  /**
   * Written before any provider call, so a deployment lost in flight leaves a trace.
   *
   * `ON CONFLICT (id)` suppresses only a repeat of the *same* row (same deploymentId) — the ordinary
   * idempotent case. It deliberately does NOT suppress a violation of the partial
   * `deployment_in_flight` unique index: a *different* deploymentId for the same identity means another
   * delivery won a race, and the raised constraint is the signal `DeploymentService.open` catches to
   * report the winner's record instead of deploying twice. Suppressing that would let the loser deploy
   * a second time — the exact double-deploy the index exists to stop.
   */
  async create(record: DeploymentRecordData): Promise<void> {
    await this.pool.query(
      `INSERT INTO deployment (id, run_id, project_id, environment, service, release_id, artifact_id,
         digest, source, release_verified, verification_ref, strategy, rollback_of, mechanism, state,
         reason, provider, provider_deployment_id, endpoint_host, endpoint_port, findings, verification,
         created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
       ON CONFLICT (id) DO NOTHING`,
      [
        record.deploymentId,
        record.runId,
        record.target.projectId,
        record.target.environment,
        record.target.service,
        record.release.releaseId,
        record.release.artifactId,
        record.release.digest,
        record.release.source,
        record.release.verification.passed,
        record.release.verification.reference.length === 0 ? null : record.release.verification.reference,
        record.strategy,
        record.rollbackOf,
        record.mechanism,
        record.state,
        record.reason,
        record.provider,
        record.providerDeploymentId,
        record.endpoint?.host ?? null,
        record.endpoint?.port ?? null,
        JSON.stringify(record.findings),
        record.verification === null ? null : JSON.stringify(record.verification),
        record.createdAt,
        record.updatedAt,
      ],
    );
  }

  /** Only the mutable fields are settable, and only through this whitelist. */
  async update(deploymentId: string, patch: DeploymentPatchData): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [deploymentId];
    const set = (column: string, value: unknown): void => {
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };

    if (patch.state !== undefined) set('state', patch.state);
    if (patch.reason !== undefined) set('reason', patch.reason);
    if (patch.providerDeploymentId !== undefined) set('provider_deployment_id', patch.providerDeploymentId);
    if (patch.mechanism !== undefined) set('mechanism', patch.mechanism);
    if (patch.endpoint !== undefined) {
      set('endpoint_host', patch.endpoint === null ? null : patch.endpoint.host);
      set('endpoint_port', patch.endpoint === null ? null : patch.endpoint.port);
    }
    if (patch.findings !== undefined) set('findings', JSON.stringify(patch.findings));
    if (patch.verification !== undefined) {
      set('verification', patch.verification === null ? null : JSON.stringify(patch.verification));
    }
    sets.push('updated_at = now()');

    await this.pool.query(`UPDATE deployment SET ${sets.join(', ')} WHERE id = $1`, values);
  }

  /** A project only reads its own deployments; the sweep omits `projectId` deliberately. */
  async get(deploymentId: string, projectId?: string): Promise<DeploymentRecordData | null> {
    const rows =
      projectId === undefined
        ? await this.pool.query<DeploymentRow>(`SELECT ${COLUMNS} FROM deployment WHERE id = $1`, [
            deploymentId,
          ])
        : await this.pool.query<DeploymentRow>(
            `SELECT ${COLUMNS} FROM deployment WHERE id = $1 AND project_id = $2`,
            [deploymentId, projectId],
          );
    const row = rows.rows[0];
    return row === undefined ? null : toRecord(row);
  }

  /** The most recent deployment for this identity — the lookup that makes a repeat idempotent. */
  async findByKey(key: DeploymentKeyData): Promise<DeploymentRecordData | null> {
    const rows = await this.pool.query<DeploymentRow>(
      `SELECT ${COLUMNS} FROM deployment
        WHERE project_id = $1 AND environment = $2 AND service = $3 AND release_id = $4 AND digest = $5
        ORDER BY created_at DESC
        LIMIT 1`,
      [key.projectId, key.environment, key.service, key.releaseId, key.digest],
    );
    const row = rows.rows[0];
    return row === undefined ? null : toRecord(row);
  }

  /**
   * Every deployment recorded for one run, most recent first.
   *
   * This is the remediation loop's entry point: an alert names a run, and this answers what that run
   * deployed, so the loop can find the release that needs returning from. It is a read used by the
   * sweep, so — like `listUnfinished` — it is not project-scoped; the caller is the system.
   */
  async listByRun(runId: string): Promise<DeploymentRecordData[]> {
    const rows = await this.pool.query<DeploymentRow>(
      `SELECT ${COLUMNS} FROM deployment WHERE run_id = $1 ORDER BY created_at DESC`,
      [runId],
    );
    return rows.rows.map(toRecord);
  }

  /**
   * The deployment history for one target, most recent first — how the loop finds the last
   * **known-good** release to return to, which the failed deployment alone cannot name.
   */
  async listByTarget(target: PersistedDeploymentTarget, limit = 20): Promise<DeploymentRecordData[]> {
    const rows = await this.pool.query<DeploymentRow>(
      `SELECT ${COLUMNS} FROM deployment
        WHERE project_id = $1 AND environment = $2 AND service = $3
        ORDER BY created_at DESC
        LIMIT $4`,
      [target.projectId, target.environment, target.service, Math.max(1, Math.floor(limit))],
    );
    return rows.rows.map(toRecord);
  }

  /**
   * Every deployment of one project, most recent first — what the console's Deployment card and Projects
   * row read. A deployment belongs to the product, not to the run that requested it: a console deploy
   * starts its own release run, so the run being viewed would otherwise always read "not deployed".
   */
  async listByProject(projectId: string, limit = 50): Promise<DeploymentRecordData[]> {
    const rows = await this.pool.query<DeploymentRow>(
      `SELECT ${COLUMNS} FROM deployment WHERE project_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [projectId, Math.max(1, Math.floor(limit))],
    );
    return rows.rows.map(toRecord);
  }

  /**
   * The newest `succeeded` deployment of a project, or null — the only lookup the console's
   * `/apps/<projectId>/` proxy performs. No port is derived: the record either carries the endpoint the
   * provider observed or it carries none, and the proxy reports the product as unreachable.
   */
  async latestServing(projectId: string): Promise<DeploymentRecordData | null> {
    const rows = await this.pool.query<DeploymentRow>(
      `SELECT ${COLUMNS} FROM deployment
        WHERE project_id = $1 AND state = 'succeeded'
        ORDER BY created_at DESC
        LIMIT 1`,
      [projectId],
    );
    const row = rows.rows[0];
    return row === undefined ? null : toRecord(row);
  }

  /** Deployments that have not settled — the reconciler's work list. `blocked` is not one of these. */
  async listUnfinished(olderThanMs: number): Promise<DeploymentRecordData[]> {
    const rows = await this.pool.query<DeploymentRow>(
      `SELECT ${COLUMNS} FROM deployment
        WHERE state IN ('requested','preparing','deploying','verifying','rollback_pending','unresolved')
          AND created_at < now() - make_interval(secs => $1::double precision)
        ORDER BY created_at ASC`,
      [Math.max(0, olderThanMs) / 1000],
    );
    return rows.rows.map(toRecord);
  }

  /**
   * The reconciler's verdict. Returns false when the deployment had already settled, so a settled record
   * is never overwritten — while an `unresolved` one may be, because new evidence answered the question.
   */
  async resolve(
    deploymentId: string,
    state: PersistedReconciledDeploymentState,
    reason: string,
  ): Promise<boolean> {
    if (!STATES.includes(state)) {
      return false;
    }
    const result = await this.pool.query(
      `UPDATE deployment SET state = $2, reason = $3, updated_at = now()
        WHERE id = $1 AND state NOT IN ('succeeded','failed','rejected','rolled_back')`,
      [deploymentId, state, reason],
    );
    return (result.rowCount ?? 0) > 0;
  }
}
