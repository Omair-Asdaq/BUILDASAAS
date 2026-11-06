import { createHash } from 'node:crypto';

import type { Pool } from 'pg';

import { appendChained } from './event-log.js';
import type { AppendEventInput } from './event-log.js';
import type { EffectKey } from './effect-ledger.js';
import type { ReconciliationFinding } from './reconcile.js';

/**
 * Persisted run state (migration `0012_run_state`, `canceled` added by `0022_run_cancel`).
 *
 * `unresolved` is not a failure: it means the run did not reach a terminal state the system can
 * attest to — an effect whose outcome is unknown, or a delivery that never finished. `canceled` is a
 * verdict about *intent*: the run stopped because an operator asked it to. It says nothing about the
 * effects of the stages that already ran, and no claim is released or re-owned to produce it.
 */
export type PersistedRunStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'unresolved'
  | 'canceled';
export type TerminalRunStatus = 'succeeded' | 'failed' | 'unresolved' | 'canceled';

/** A durable cancellation intent. It is a request, not an outcome, and never an effect rollback. */
export interface CancelIntent {
  runId: string;
  requestedAt: string;
  by: string;
  reason: string | null;
}

export interface RequestCancelInput {
  /** The principal asking. Recorded on the run row and on the audit event. */
  actor: string;
  reason?: string;
}

export type CancelRequestResult =
  | { outcome: 'requested'; intent: CancelIntent }
  | { outcome: 'already-requested'; intent: CancelIntent }
  | { outcome: 'missing' }
  | { outcome: 'already-terminal'; status: PersistedRunStatus };

/** A run is terminal once a verdict is recorded; a terminal run cannot be asked to cancel. */
const TERMINAL_RUN_STATUSES: readonly PersistedRunStatus[] = [
  'succeeded',
  'failed',
  'unresolved',
  'canceled',
];

export interface RequestRunInput {
  runId: string;
  kind: string;
  actor: string;
  productId?: string;
  /** JSON-serializable request; `start` clears it, while strict-mode `startBound` retains it. */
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
  /** When supplied, restrict before pagination; an empty list matches no runs. */
  projectIds?: readonly string[];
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

/** A claim that was taken and never recorded complete: the effect's outcome is unknown. */
export interface StalledEffect {
  runId: string;
  stageKey: string;
  effectKey: string;
  detail: string;
  claimedAt: string;
  /** Null for a row written before migration `0019_effect_claim_owner`: no attempt owns it. */
  ownerToken: string | null;
}

/**
 * What an operator must state before the system accepts a terminal state by hand. `workStopped` is a
 * literal `true` at every typed boundary, so an omitted or `false` attestation cannot type-check, and
 * the store re-checks it for callers that bypass the wire contract.
 */
export interface RecoveryEvidence {
  workStopped: true;
  /** Where the evidence came from: a ticket, a queue inspection, a process listing. */
  reference: string;
}

/** A hand-set verdict. Success is not offered: an operator cannot attest that work succeeded. */
export type RecoveryVerdict = 'failed' | 'unresolved';

export interface ResolveStalledRunInput {
  status: RecoveryVerdict;
  reason: string;
  evidence: RecoveryEvidence;
}

export interface EscalateStalledClaimInput {
  reason: string;
  evidence: RecoveryEvidence;
}

export type StalledRunResolution =
  | { outcome: 'resolved'; runId: string; status: RecoveryVerdict; stalledEffects: number }
  | { outcome: 'missing' }
  | { outcome: 'already-terminal'; status: PersistedRunStatus };

export type ClaimEscalation =
  | { outcome: 'escalated'; ownerToken: string | null }
  | { outcome: 'missing' }
  | { outcome: 'applied' };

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
  /** When a cancellation was asked for, or `null`. The intent outlives the request that set it. */
  cancelRequestedAt: string | null;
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
  cancel_requested_at: Date | null;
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
    cancelRequestedAt:
      row.cancel_requested_at === null ? null : row.cancel_requested_at.toISOString(),
  };
}

const COLUMNS =
  'id, kind, actor, product_id, status, attempt, reason, requested_at, started_at, finished_at, ' +
  'cancel_requested_at';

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

  /** Match pending requests by JSON value; retain legacy fingerprint matching after payload cleanup. */
  async matchesDispatchRequest(runId: string, request: unknown, queue: string): Promise<boolean> {
    const serialized = JSON.stringify(request);
    if (serialized === undefined) return false;
    const fingerprint = createHash('sha256').update(serialized).digest('hex');
    const rows = await this.pool.query<{ matches: boolean }>(
      `SELECT (dispatch_queue = $3 AND CASE
        WHEN dispatch_request IS NOT NULL THEN dispatch_request = $4::jsonb
        ELSE dispatch_fingerprint = $2 END) AS matches
         FROM run WHERE id = $1`,
      [runId, fingerprint, queue, serialized],
    );
    return rows.rows[0]?.matches === true;
  }

  /**
   * Atomically start only a delivery matching its retained JSONB intent and configured queue.
   * A verified pending cancellation and its audit event commit together without starting work. A running cancellation is
   * refused so a duplicate delivery cannot close a run that another worker may still be executing.
   * Refusal is deliberately ambiguous: missing, terminal, running-canceled, unverifiable or mismatched.
   * The caller must not change it based on a refusal. This does not claim a worker lease.
   * The payload remains stored for retry identity and therefore needs an explicit retention policy.
   * The experimental strict worker uses this primitive; it does not recover legacy runs.
   */
  async startBound(runId: string, queue: string, request: unknown, attempt?: number): Promise<'started' | 'canceled' | 'refused'> {
    const serialized = JSON.stringify(request);
    if (serialized === undefined || queue.trim() === '') {
      throw new Error('bound start requires a serializable request and a non-empty queue');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query<{ status: 'running' | 'canceled' }>(
      `UPDATE run SET
         status = CASE WHEN status = 'pending' AND cancel_requested_at IS NOT NULL THEN 'canceled' ELSE 'running' END,
         started_at = CASE WHEN status = 'pending' AND cancel_requested_at IS NOT NULL THEN started_at ELSE COALESCE(started_at, now()) END,
         finished_at = CASE WHEN status = 'pending' AND cancel_requested_at IS NOT NULL THEN now() ELSE finished_at END,
         reason = CASE WHEN status = 'pending' AND cancel_requested_at IS NOT NULL THEN 'cancellation requested before execution; no stage was attempted' ELSE reason END,
         attempt = CASE WHEN status = 'pending' AND cancel_requested_at IS NOT NULL THEN attempt ELSE COALESCE($2::integer, attempt) END,
         dispatch_attempted_at = NULL
        WHERE id = $1 AND (status = 'pending' OR (status = 'running' AND cancel_requested_at IS NULL))
          AND dispatch_queue = $3 AND dispatch_request = $4::jsonb
        RETURNING status`,
      [runId, attempt ?? null, queue, serialized],
    );
      const status = result.rows[0]?.status;
      if (status === 'canceled') {
        await appendChained(client, { actor: 'system', type: 'run.canceled', payload: {
          runId, status: 'canceled', reason: 'cancellation requested before execution; no stage was attempted', stages: [],
        } });
      }
      await client.query('COMMIT');
      return status === 'running' ? 'started' : status === 'canceled' ? 'canceled' : 'refused';
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Atomically finish a matching bound run and append its terminal event. This is not an ownership
   * lease and deliberately retains the request pending a retention
   * policy. A mismatch or a terminal row cannot be changed through this operation.
   */
  async finishBound(input: {
    runId: string; queue: string; request: unknown; status: TerminalRunStatus; reason?: string; attempt?: number;
  }): Promise<void> {
    const serialized = JSON.stringify(input.request);
    if (serialized === undefined || input.queue.trim() === '' || !TERMINAL_RUN_STATUSES.includes(input.status)) {
      throw new Error('bound finish requires a serializable request, queue and terminal status');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query<{ actor: string }>(
        `UPDATE run SET status = $2, reason = $3, finished_at = now()
          WHERE id = $1 AND status = 'running' AND dispatch_queue = $4 AND dispatch_request = $5::jsonb
            AND ($2 <> 'succeeded' OR cancel_requested_at IS NULL)
          RETURNING actor`,
        [input.runId, input.status, input.reason ?? null, input.queue, serialized],
      );
      const actor = result.rows[0]?.actor;
      if (actor === undefined) throw new Error('bound finish refused: run missing, terminal, intent mismatch or cancellation pending');
      await appendChained(client, { actor, type: input.status === 'canceled' ? 'run.canceled' : 'run.finished',
        payload: { runId: input.runId, status: input.status,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
          ...(input.attempt === undefined ? {} : { attempt: input.attempt }) } });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /** Marks the run as executing, rejecting missing and terminal records before any effects run. */
  async start(runId: string, attempt?: number): Promise<void> {
    const result = await this.pool.query(
      // COALESCE, not a bare assignment: an omitted attempt must leave the recorded value alone, not
      // overwrite it with NULL. A redelivery that does not know the attempt number must not erase it.
      `UPDATE run SET status = 'running', started_at = COALESCE(started_at, now()),
                      attempt = COALESCE($2::integer, attempt),
                      dispatch_request = NULL, dispatch_options = NULL, dispatch_attempted_at = NULL
        WHERE id = $1 AND status IN ('pending', 'running') AND cancel_requested_at IS NULL`,
      [runId, attempt ?? null],
    );
    if ((result.rowCount ?? 0) === 0) {
      throw new Error(`cannot start run '${runId}': missing, already terminal or cancellation pending`);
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
        WHERE id = $1 AND status IN ('pending', 'running')
          AND ($2 <> 'succeeded' OR cancel_requested_at IS NULL)`,
      [runId, status, reason ?? null],
    );
    if ((result.rowCount ?? 0) === 0) {
      throw new Error(`cannot finish run '${runId}': missing, already terminal or cancellation pending`);
    }
  }

  /** Atomically records an unbound legacy verdict and its terminal event; this does not bind delivery identity. */
  async finishWithEvent(input: {
    runId: string; status: TerminalRunStatus; reason?: string; attempt?: number; preStart?: boolean;
  }): Promise<void> {
    if (!TERMINAL_RUN_STATUSES.includes(input.status)) throw new Error('invalid terminal status');
    if (input.preStart === true && input.status !== 'canceled') throw new Error('pre-start finish must be canceled');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query<{ actor: string }>(
        `UPDATE run SET status = $2, reason = $3, finished_at = now()
          WHERE id = $1 AND status IN ('pending', 'running')
            AND ($2 <> 'succeeded' OR cancel_requested_at IS NULL)
            AND (NOT $4::boolean OR (status = 'pending' AND cancel_requested_at IS NOT NULL))
          RETURNING actor`, [input.runId, input.status, input.reason ?? null, input.preStart === true]);
      const actor = result.rows[0]?.actor;
      if (actor === undefined) throw new Error('atomic finish refused: missing, terminal or cancellation pending');
      await appendChained(client, { actor, type: input.status === 'canceled' ? 'run.canceled' : 'run.finished',
        payload: { runId: input.runId, status: input.status,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
          ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
          ...(input.preStart === true ? { stages: [] } : {}) } });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Records the intent to cancel a run that is still open: three columns and one audit event, in the
   * same transaction, under a row lock. Idempotent — a second request returns the intent already
   * recorded and writes no second event — and refused for a terminal run, because a verdict that has
   * already been written is not re-opened by asking. A request, not an outcome: nothing here releases,
   * completes, deletes or re-owns a claim, and no stage is interrupted.
   */
  async requestCancel(
    runId: string,
    input: RequestCancelInput,
    audit?: (intent: CancelIntent) => AppendEventInput,
    projectIds?: readonly string[],
  ): Promise<CancelRequestResult> {
    if (typeof input.actor !== 'string' || input.actor.trim() === '') {
      throw new Error('cancel: an actor is required');
    }
    const reason =
      input.reason === undefined || input.reason.trim() === '' ? null : input.reason.trim();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query<{
        status: PersistedRunStatus;
        cancel_requested_at: Date | null;
        cancel_requested_by: string | null;
        cancel_reason: string | null;
      }>(
        `SELECT status, cancel_requested_at, cancel_requested_by, cancel_reason FROM run
          WHERE id = $1 AND ($2::text[] IS NULL OR product_id = ANY($2::text[])) FOR UPDATE`,
        [runId, projectIds ?? null],
      );
      const recorded = current.rows[0];
      if (recorded === undefined) {
        await client.query('COMMIT');
        return { outcome: 'missing' };
      }
      if (TERMINAL_RUN_STATUSES.includes(recorded.status)) {
        await client.query('COMMIT');
        return { outcome: 'already-terminal', status: recorded.status };
      }
      if (recorded.cancel_requested_at !== null) {
        await client.query('COMMIT');
        return {
          outcome: 'already-requested',
          intent: {
            runId,
            requestedAt: recorded.cancel_requested_at.toISOString(),
            by: recorded.cancel_requested_by ?? input.actor,
            reason: recorded.cancel_reason,
          },
        };
      }
      const updated = await client.query<{ cancel_requested_at: Date }>(
        `UPDATE run SET cancel_requested_at = now(), cancel_requested_by = $2, cancel_reason = $3
          WHERE id = $1 AND status IN ('pending', 'running') AND cancel_requested_at IS NULL
          RETURNING cancel_requested_at`,
        [runId, input.actor, reason],
      );
      const stamped = updated.rows[0];
      if ((updated.rowCount ?? 0) !== 1 || stamped === undefined) {
        throw new Error(`cannot cancel run '${runId}': the row changed under the lock`);
      }
      const intent: CancelIntent = {
        runId,
        requestedAt: stamped.cancel_requested_at.toISOString(),
        by: input.actor,
        reason,
      };
      if (audit !== undefined) {
        await appendChained(client, audit(intent));
      }
      await client.query('COMMIT');
      return { outcome: 'requested', intent };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Whether a cancellation has been asked for. `false` for a run that does not exist: the question is
   * "should this stop", and a record nothing can start is not a reason to stop anything.
   */
  async cancelRequested(runId: string): Promise<boolean> {
    const rows = await this.pool.query<{ requested: boolean }>(
      'SELECT (cancel_requested_at IS NOT NULL) AS requested FROM run WHERE id = $1',
      [runId],
    );
    return rows.rows[0]?.requested === true;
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
          AND ($4::text[] IS NULL OR product_id = ANY($4::text[]))
        ORDER BY requested_at DESC, id DESC
        LIMIT $3`,
      [filter.status ?? null, filter.before ?? null, limit, filter.projectIds ?? null],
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

  /**
   * Every claim that was taken and never recorded complete, oldest first. This is the operator's
   * worklist: each row is a claim whose effect may or may not have happened, so it is read and never
   * acted on automatically.
   */
  async listStalledEffects(limit = 200, runId?: string, offset = 0): Promise<StalledEffect[]> {
    const bounded = Math.min(Math.max(1, Math.trunc(limit)), 1000);
    const skip = Math.max(0, Math.trunc(offset));
    const rows = await this.pool.query<{
      run_id: string;
      stage_key: string;
      effect_key: string;
      detail: string;
      claimed_at: Date;
      owner_token: string | null;
    }>(
      `SELECT run_id, stage_key, effect_key, detail, claimed_at, owner_token
         FROM stage_effect
        WHERE applied_at IS NULL AND ($2::text IS NULL OR run_id = $2)
        ORDER BY claimed_at ASC, run_id ASC, stage_key ASC, effect_key ASC
        LIMIT $1 OFFSET $3`,
      [bounded, runId ?? null, skip],
    );
    return rows.rows.map((row) => ({
      runId: row.run_id,
      stageKey: row.stage_key,
      effectKey: row.effect_key,
      detail: row.detail,
      claimedAt: row.claimed_at.toISOString(),
      ownerToken: row.owner_token,
    }));
  }

  /**
   * Records an operator's terminal verdict for a stalled run, under a row lock, with the audit event
   * in the same transaction. Nothing is re-applied and no claim is deleted or re-owned: the claims
   * stay exactly as they are, because only the operator's evidence says the work has stopped, and an
   * applied effect can never be safely retried. A resolved `pending` run also loses its retained
   * dispatch payload, so the recovery dispatcher cannot submit it afterwards.
   */
  async resolveStalled(
    runId: string,
    input: ResolveStalledRunInput,
    audit?: (resolution: {
      runId: string;
      status: RecoveryVerdict;
      reason: string;
      evidence: RecoveryEvidence;
      stalledEffects: number;
    }) => AppendEventInput,
  ): Promise<StalledRunResolution> {
    assertRecoveryInput(input.status, input.reason, input.evidence);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query<{ status: PersistedRunStatus }>(
        'SELECT status FROM run WHERE id = $1 FOR UPDATE',
        [runId],
      );
      const recorded = current.rows[0];
      if (recorded === undefined) {
        await client.query('COMMIT');
        return { outcome: 'missing' };
      }
      if (recorded.status !== 'pending' && recorded.status !== 'running') {
        await client.query('COMMIT');
        return { outcome: 'already-terminal', status: recorded.status };
      }
      const updated = await client.query(
        `UPDATE run SET status = $2, reason = $3, finished_at = now(),
                        dispatch_request = NULL, dispatch_options = NULL, dispatch_attempted_at = NULL
          WHERE id = $1 AND status IN ('pending', 'running')`,
        [runId, input.status, input.reason],
      );
      if ((updated.rowCount ?? 0) !== 1) {
        throw new Error(`cannot resolve run '${runId}': the row changed under the lock`);
      }
      const stalled = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM stage_effect WHERE run_id = $1 AND applied_at IS NULL`,
        [runId],
      );
      const stalledEffects = Number(stalled.rows[0]?.count ?? 0);
      if (audit !== undefined) {
        await appendChained(
          client,
          audit({
            runId,
            status: input.status,
            reason: input.reason,
            evidence: input.evidence,
            stalledEffects,
          }),
        );
      }
      await client.query('COMMIT');
      return { outcome: 'resolved', runId, status: input.status, stalledEffects };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Records an operator's escalation of one stalled claim. The row is read under a lock and left
   * untouched — no completion, no release, no owner change — so an effect whose outcome is unknown
   * is never re-armed by the act of reporting it.
   */
  async escalateStalledClaim(
    key: EffectKey,
    input: EscalateStalledClaimInput,
    audit?: (escalation: {
      runId: string;
      stageKey: string;
      effectKey: string;
      ownerToken: string | null;
      reason: string;
      evidence: RecoveryEvidence;
    }) => AppendEventInput,
  ): Promise<ClaimEscalation> {
    assertRecoveryInput('unresolved', input.reason, input.evidence);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const claim = await client.query<{ owner_token: string | null; applied: boolean }>(
        `SELECT owner_token, (applied_at IS NOT NULL) AS applied FROM stage_effect
          WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 FOR UPDATE`,
        [key.runId, key.stageKey, key.effectKey],
      );
      const row = claim.rows[0];
      if (row === undefined) {
        await client.query('COMMIT');
        return { outcome: 'missing' };
      }
      if (row.applied) {
        await client.query('COMMIT');
        return { outcome: 'applied' };
      }
      if (audit !== undefined) {
        await appendChained(
          client,
          audit({
            runId: key.runId,
            stageKey: key.stageKey,
            effectKey: key.effectKey,
            ownerToken: row.owner_token,
            reason: input.reason,
            evidence: input.evidence,
          }),
        );
      }
      await client.query('COMMIT');
      return { outcome: 'escalated', ownerToken: row.owner_token };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}

/**
 * Fail closed on the evidence itself, not only at the HTTP boundary: the store is callable from any
 * process, and a verdict accepted without an attestation is a verdict nobody established.
 */
function assertRecoveryInput(
  status: RecoveryVerdict,
  reason: string,
  evidence: RecoveryEvidence,
): void {
  if (status !== 'failed' && status !== 'unresolved') {
    throw new Error(`recovery: unknown verdict '${String(status)}'`);
  }
  if (typeof reason !== 'string' || reason.trim() === '') {
    throw new Error('recovery: a reason is required');
  }
  if (evidence === null || typeof evidence !== 'object' || evidence.workStopped !== true) {
    throw new Error('recovery: requires explicit evidence that the work has stopped');
  }
  if (typeof evidence.reference !== 'string' || evidence.reference.trim() === '') {
    throw new Error('recovery: evidence must name a reference');
  }
}
