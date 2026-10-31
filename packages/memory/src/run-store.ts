import { createHash } from 'node:crypto';

import type { Pool } from 'pg';

import { appendChained } from './event-log.js';
import type { ReconciliationFinding } from './reconcile.js';

/**
 * Persisted run state (migration `0012_run_state`).
 *
 * `unresolved` is not a failure: it means the run did not reach a terminal state the system can
 * attest to — an effect whose outcome is unknown, or a delivery that never finished.
 */
export type PersistedRunStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'unresolved';
export type TerminalRunStatus = 'succeeded' | 'failed' | 'unresolved';

export interface RequestRunInput {
  runId: string;
  kind: string;
  actor: string;
  productId?: string;
  /** JSON-serializable job request retained only until the run starts. */
  dispatchRequest?: unknown;
  /** Producer retry settings retained with the request for a recovery dispatch. */
  dispatchOptions?: unknown;
  /** Queue that is allowed to recover this request. */
  dispatchQueue?: string;
}

export interface PendingDispatch {
  runId: string;
  request: unknown;
  options: unknown;
}

export interface ListRunsFilter {
  status?: PersistedRunStatus;
  /** ISO-8601; returns runs requested strictly before it. */
  before?: string;
  /** 1–500, default 50. */
  limit?: number;
}

export interface UnfinishedRun {
  runId: string;
  status: PersistedRunStatus;
  requestedAt: string;
  startedAt: string | null;
}

export interface RunRecord {
  runId: string;
  kind: string;
  actor: string;
  productId: string | null;
  status: PersistedRunStatus;
  attempt: number | null;
  reason: string | null;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

interface RunRow {
  id: string;
  kind: string;
  actor: string;
  product_id: string | null;
  status: PersistedRunStatus;
  attempt: number | null;
  reason: string | null;
  requested_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

function toRecord(row: RunRow): RunRecord {
  return {
    runId: row.id,
    kind: row.kind,
    actor: row.actor,
    productId: row.product_id,
    status: row.status,
    attempt: row.attempt,
    reason: row.reason,
    requestedAt: row.requested_at.toISOString(),
    startedAt: row.started_at === null ? null : row.started_at.toISOString(),
    finishedAt: row.finished_at === null ? null : row.finished_at.toISOString(),
  };
}

const COLUMNS =
  'id, kind, actor, product_id, status, attempt, reason, requested_at, started_at, finished_at';

/**
 * The run record. It satisfies `RunStore` in `@buildasaas/runtime` structurally, the same way
 * `PostgresEventLog` satisfies `EventSink`, so this package needs no dependency on the runtime.
 */
export class PostgresRunStore {
  constructor(private readonly pool: Pool) {}

  /**
   * Records the intent to run. Written **before** the job is enqueued, so a job lost in flight leaves
   * a `pending` row instead of no trace at all (R55). Idempotent on the run id.
   */
  async request(input: RequestRunInput): Promise<void> {
    await this.requestNew(input);
  }

  /** Atomically reserves a new ID; false means an existing run owns it. */
  async requestNew(input: RequestRunInput): Promise<boolean> {
    const request = input.dispatchRequest === undefined ? null : JSON.stringify(input.dispatchRequest);
    const options = input.dispatchOptions === undefined ? null : JSON.stringify(input.dispatchOptions);
    if ((input.dispatchRequest !== undefined && request === undefined) ||
        (input.dispatchOptions !== undefined && options === undefined)) {
      throw new Error('pending dispatch data must be JSON-serializable');
    }
    const result = await this.pool.query(
      `INSERT INTO run (id, kind, actor, product_id, status, dispatch_request, dispatch_options, dispatch_queue, dispatch_fingerprint)
       VALUES ($1, $2, $3, $4, 'pending', $5::jsonb, $6::jsonb, $7, $8)
       ON CONFLICT (id) DO NOTHING`,
      [input.runId, input.kind, input.actor, input.productId ?? null, request, options, input.dispatchQueue ?? null,
        request === null ? null : createHash('sha256').update(request).digest('hex')],
    );
    return (result.rowCount ?? 0) === 1;
  }

  /** Existing internal submissions are idempotent only for exactly the same serialized request. */
  async matchesDispatchRequest(runId: string, request: unknown, queue: string): Promise<boolean> {
    const serialized = JSON.stringify(request);
    if (serialized === undefined) return false;
    const fingerprint = createHash('sha256').update(serialized).digest('hex');
    const rows = await this.pool.query<{ matches: boolean }>(
      `SELECT (dispatch_fingerprint = $2 AND dispatch_queue = $3) AS matches FROM run WHERE id = $1`,
      [runId, fingerprint, queue],
    );
    return rows.rows[0]?.matches === true;
  }

  /** Marks the run as executing, rejecting missing and terminal records before any effects run. */
  async start(runId: string, attempt?: number): Promise<void> {
    const result = await this.pool.query(
      // COALESCE, not a bare assignment: an omitted attempt must leave the recorded value alone, not
      // overwrite it with NULL. A redelivery that does not know the attempt number must not erase it.
      `UPDATE run SET status = 'running', started_at = COALESCE(started_at, now()),
                      attempt = COALESCE($2::integer, attempt),
                      dispatch_request = NULL, dispatch_options = NULL, dispatch_attempted_at = NULL
        WHERE id = $1 AND status IN ('pending', 'running')`,
      [runId, attempt ?? null],
    );
    if ((result.rowCount ?? 0) === 0) {
      throw new Error(`cannot start run '${runId}': missing or already terminal`);
    }
  }

  /** Oldest pending requests with durable payloads; historical rows without one cannot be replayed. */
  async listPendingDispatches(queue: string, limit = 100, retryAfterMs = 30_000): Promise<PendingDispatch[]> {
    if (!Number.isFinite(limit) || !Number.isFinite(retryAfterMs) || retryAfterMs < 0) {
      throw new Error('pending dispatch limit and retry interval must be finite and non-negative');
    }
    const bounded = Math.min(Math.max(1, Math.trunc(limit)), 500);
    const rows = await this.pool.query<{ id: string; dispatch_request: unknown; dispatch_options: unknown }>(
      `SELECT id, dispatch_request, dispatch_options FROM run
        WHERE status = 'pending' AND dispatch_request IS NOT NULL AND dispatch_queue = $1
          AND (dispatch_attempted_at IS NULL OR dispatch_attempted_at < now() - make_interval(secs => $3::double precision))
        ORDER BY dispatch_attempted_at ASC NULLS FIRST, requested_at ASC, id ASC LIMIT $2`,
      [queue, bounded, retryAfterMs / 1000],
    );
    return rows.rows.map((row) => ({ runId: row.id, request: row.dispatch_request, options: row.dispatch_options }));
  }

  /** Prevent repeatedly dispatching an old queued run from starving newer pending requests. */
  async markDispatchAttempt(runId: string): Promise<void> {
    await this.pool.query(
      `UPDATE run SET dispatch_attempted_at = now() WHERE id = $1 AND status = 'pending'`,
      [runId],
    );
  }

  /** Records the terminal state, rejecting if the guarded update did not win. */
  async finish(runId: string, status: TerminalRunStatus, reason?: string): Promise<void> {
    const result = await this.pool.query(
      `UPDATE run SET status = $2, reason = $3, finished_at = now()
        WHERE id = $1 AND status IN ('pending', 'running')`,
      [runId, status, reason ?? null],
    );
    if ((result.rowCount ?? 0) === 0) {
      throw new Error(`cannot finish run '${runId}': missing or already terminal`);
    }
  }

  async get(runId: string): Promise<RunRecord | null> {
    const rows = await this.pool.query<RunRow>(`SELECT ${COLUMNS} FROM run WHERE id = $1`, [runId]);
    const row = rows.rows[0];
    return row === undefined ? null : toRecord(row);
  }

  /**
   * The most recent runs, newest first — the operator's list. `before` pages by `requested_at`
   * (exclusive); `status` narrows to one persisted state, never a merged "done" bucket.
   */
  async list(filter: ListRunsFilter = {}): Promise<RunRecord[]> {
    const limit = Math.min(Math.max(1, Math.trunc(filter.limit ?? 50)), 500);
    const rows = await this.pool.query<RunRow>(
      `SELECT ${COLUMNS} FROM run
        WHERE ($1::text IS NULL OR status = $1)
          AND ($2::timestamptz IS NULL OR requested_at < $2)
        ORDER BY requested_at DESC, id DESC
        LIMIT $3`,
      [filter.status ?? null, filter.before ?? null, limit],
    );
    return rows.rows.map((row) => toRecord(row));
  }

  /**
   * The run's status, or `null` when there is no record. Satisfies the control plane's
   * `RunStatusResolver` structurally, so the engine can report the run's verdict rather than the
   * queue's delivery state (R60) without depending on this package.
   */
  async statusOf(runId: string): Promise<PersistedRunStatus | null> {
    const rows = await this.pool.query<{ status: PersistedRunStatus }>(
      'SELECT status FROM run WHERE id = $1',
      [runId],
    );
    return rows.rows[0]?.status ?? null;
  }

  /**
   * Unfinished runs requested before the threshold. Age alone does not establish job or worker death.
   */
  async listUnfinished(olderThanMs: number): Promise<UnfinishedRun[]> {
    const rows = await this.pool.query<Pick<RunRow, 'id' | 'status' | 'requested_at' | 'started_at'>>(
      `SELECT id, status, requested_at, started_at FROM run
        WHERE status IN ('pending', 'running')
          AND requested_at < now() - make_interval(secs => $1::double precision)
        ORDER BY requested_at ASC`,
      [Math.max(0, olderThanMs) / 1000],
    );
    return rows.rows.map((row) => ({
      runId: row.id,
      status: row.status,
      requestedAt: row.requested_at.toISOString(),
      startedAt: row.started_at === null ? null : row.started_at.toISOString(),
    }));
  }

  /**
   * Records a bounded, durable observation without changing run state. The row lock serializes
   * concurrent sweepers and rechecks that the observed state is still unfinished and old.
   */
  async recordReconciliationNotice(
    finding: ReconciliationFinding,
    staleAfterMs: number,
    repeatAfterMs: number,
  ): Promise<boolean> {
    if (!Number.isFinite(staleAfterMs) || staleAfterMs < 0 || !Number.isFinite(repeatAfterMs) || repeatAfterMs <= 0) {
      throw new Error('reconciliation notice intervals must be finite and non-negative, with a positive repeat interval');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query(
        `SELECT 1 FROM run WHERE id = $1 AND status = $2 AND status IN ('pending', 'running')
          AND requested_at < now() - make_interval(secs => $3::double precision) FOR UPDATE`,
        [finding.runId, finding.previousStatus, staleAfterMs / 1000],
      );
      if ((current.rowCount ?? 0) === 0) {
        await client.query('COMMIT');
        return false;
      }
      const recent = await client.query(
        `SELECT 1 FROM event_log WHERE type = 'run.reconciliation_suspected'
          AND payload->>'runId' = $1 AND at > now() - make_interval(secs => $2::double precision)
          LIMIT 1`,
        [finding.runId, repeatAfterMs / 1000],
      );
      if ((recent.rowCount ?? 0) > 0) {
        await client.query('COMMIT');
        return false;
      }
      await appendChained(client, {
        actor: 'system',
        type: 'run.reconciliation_suspected',
        payload: finding,
      });
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /** Records an explicit verdict. The caller must establish that no live work can still act. */
  async resolve(runId: string, status: TerminalRunStatus, reason: string): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE run SET status = $2, reason = $3, finished_at = now()
        WHERE id = $1 AND status IN ('pending', 'running')`,
      [runId, status, reason],
    );
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Effects claimed for this run that were never completed — the ones whose outcome is genuinely
   * unknown, and therefore the ones a human has to look at.
   */
  async countUnappliedEffects(runId: string): Promise<number> {
    const rows = await this.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM stage_effect WHERE run_id = $1 AND applied_at IS NULL`,
      [runId],
    );
    return Number(rows.rows[0]?.count ?? 0);
  }
}
