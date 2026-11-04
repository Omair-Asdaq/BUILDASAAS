import type { Pool } from 'pg';

import { appendChained } from './event-log.js';
import type { AppendEventInput } from './event-log.js';

import type { ApprovalOutcome, ApprovalRecord } from '@buildasaas/approvals';

export interface DecideApprovalInput {
  /** Human API validation remains narrower; the worker may persist a timeout escalation. */
  outcome: ApprovalOutcome;
  actor: string;
  role: string | null;
  rationale: string;
  /** Epoch ms; defaults to now. */
  decidedAt?: number;
}

interface ApprovalRow {
  id: string;
  run_id: string;
  stage_id: string;
  gate_key: string;
  operations: string[];
  required_roles: string[];
  raised_at: Date;
  decided_at: Date | null;
  outcome: ApprovalOutcome | null;
  actor: string | null;
  role: string | null;
  rationale: string | null;
  latency_ms: string | number | null;
}

function toRecord(row: ApprovalRow): ApprovalRecord {
  // node-postgres returns bigint as text; refuse precision loss rather than inventing a duration.
  const latencyMs = row.latency_ms === null ? null : Number(row.latency_ms);
  if (latencyMs !== null && !Number.isSafeInteger(latencyMs)) {
    throw new RangeError('approval latency exceeds the safe integer range');
  }
  return {
    id: row.id,
    runId: row.run_id,
    stageId: row.stage_id,
    gateKey: row.gate_key,
    operations: row.operations,
    requiredRoles: row.required_roles,
    raisedAt: row.raised_at.getTime(),
    decidedAt: row.decided_at === null ? null : row.decided_at.getTime(),
    outcome: row.outcome,
    actor: row.actor,
    role: row.role,
    rationale: row.rationale,
    latencyMs,
  };
}

const COLUMNS =
  'id, run_id, stage_id, gate_key, operations, required_roles, raised_at, decided_at, outcome, actor, role, rationale, latency_ms';

const INSERT_APPROVAL = `INSERT INTO approval (${COLUMNS})
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
  ON CONFLICT (id) DO NOTHING RETURNING ${COLUMNS}`;

function approvalValues(record: ApprovalRecord): unknown[] {
  return [
    record.id, record.runId, record.stageId, record.gateKey, JSON.stringify(record.operations),
    record.requiredRoles, new Date(record.raisedAt).toISOString(),
    record.decidedAt === null ? null : new Date(record.decidedAt).toISOString(),
    record.outcome, record.actor, record.role, record.rationale, record.latencyMs,
  ];
}

export class PostgresApprovalStore {
  constructor(private readonly pool: Pool) {}

  /** Create one record. Existing approvals are never reopened or rewritten through this method. */
  async record(record: ApprovalRecord): Promise<void> {
    const result = await this.pool.query(INSERT_APPROVAL, approvalValues(record));
    if (result.rowCount !== 1) throw new Error(`approval '${record.id}' already exists`);
  }

  /** Atomically reuse or create the same pending approval across cooperating workers. */
  async getOrCreatePending(
    proposal: ApprovalRecord,
    audit?: (created: ApprovalRecord) => AppendEventInput,
  ): Promise<{ record: ApprovalRecord; created: boolean }> {
    if (proposal.decidedAt !== null || proposal.outcome !== null || proposal.operations.length === 0) {
      throw new Error('approval proposal must be pending and name at least one operation');
    }
    const identity = JSON.stringify([
      proposal.runId, proposal.stageId, proposal.gateKey, proposal.operations,
    ]);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Transaction-scoped lock serializes this exact question across cooperating processes.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [identity]);
      const found = await client.query<ApprovalRow>(
        `SELECT ${COLUMNS} FROM approval
          WHERE run_id = $1 AND stage_id = $2 AND gate_key = $3 AND operations = $4::jsonb
            AND decided_at IS NULL
          ORDER BY raised_at ASC, id ASC LIMIT 1`,
        [proposal.runId, proposal.stageId, proposal.gateKey, JSON.stringify(proposal.operations)],
      );
      const existing = found.rows[0];
      if (existing !== undefined) {
        const record = toRecord(existing);
        // A decision needs any one listed role; an empty list permits every actor.
        if (proposal.requiredRoles.length > 0 && (record.requiredRoles.length === 0 ||
            !record.requiredRoles.every((role) => proposal.requiredRoles.includes(role)))) {
          throw new Error('existing pending approval has weaker role requirements');
        }
        await client.query('COMMIT');
        return { record, created: false };
      }
      const inserted = await client.query<ApprovalRow>(INSERT_APPROVAL, approvalValues(proposal));
      const row = inserted.rows[0];
      if (row === undefined) throw new Error(`approval '${proposal.id}' already exists`);
      const record = toRecord(row);
      if (audit !== undefined) await appendChained(client, audit(record));
      await client.query('COMMIT');
      return { record, created: true };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async listByRun(runId: string, projectIds?: readonly string[]): Promise<ApprovalRecord[]> {
    const result = await this.pool.query<ApprovalRow>(
      `SELECT ${COLUMNS} FROM approval WHERE run_id = $1
        ${projectIds === undefined ? '' : 'AND EXISTS (SELECT 1 FROM run WHERE run.id = $1 AND run.product_id = ANY($2::text[]))'}
        ORDER BY raised_at ASC`,
      projectIds === undefined ? [runId] : [runId, projectIds],
    );
    return result.rows.map((row) => toRecord(row));
  }

  listByRunScoped(runId: string, projectIds: readonly string[]): Promise<ApprovalRecord[]> {
    return this.listByRun(runId, projectIds);
  }

  /** Every undecided approval, oldest first — the operator's inbox (index `approval_pending`). */
  async listPending(limit = 200, projectIds?: readonly string[]): Promise<ApprovalRecord[]> {
    const result = await this.pool.query<ApprovalRow>(
      `SELECT ${COLUMNS} FROM approval WHERE decided_at IS NULL
        AND ($2::text[] IS NULL OR EXISTS (
          SELECT 1 FROM run WHERE run.id = approval.run_id AND run.product_id = ANY($2::text[])
        )) ORDER BY raised_at ASC LIMIT $1`,
      [Math.min(Math.max(1, Math.trunc(limit)), 1000), projectIds ?? null],
    );
    return result.rows.map((row) => toRecord(row));
  }

  /** Decided approvals, most recent first — the history governance analysis reads. */
  async listDecided(limit = 1000): Promise<ApprovalRecord[]> {
    const result = await this.pool.query<ApprovalRow>(
      `SELECT ${COLUMNS} FROM approval WHERE decided_at IS NOT NULL ORDER BY decided_at DESC LIMIT $1`,
      [Math.min(Math.max(1, Math.trunc(limit)), 5000)],
    );
    return result.rows.map((row) => toRecord(row));
  }

  /**
   * Records a decision on a pending approval, atomically: the update applies only while
   * `decided_at IS NULL`, so of two concurrent decisions exactly one lands and the other gets `null`.
   * `record` only creates a row; decisions must use this guarded transition.
   * Authorization (`authorizeDecision`) is the caller's job and must happen before this call.
   */
  async decide(
    id: string,
    input: DecideApprovalInput,
    audit?: (decided: ApprovalRecord) => AppendEventInput,
    projectIds?: readonly string[],
  ): Promise<ApprovalRecord | null> {
    const decidedAt = new Date(input.decidedAt ?? Date.now());
    // One transaction for the decision and its audit record (`audit`), so a decision can never stand
    // without its entry in the hash-chained log, nor the entry without the decision.
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query<ApprovalRow>(
        `UPDATE approval
            SET decided_at = $2, outcome = $3, actor = $4, role = $5, rationale = $6,
                latency_ms = GREATEST(0, EXTRACT(EPOCH FROM ($2::timestamptz - raised_at)) * 1000)::bigint
          WHERE id = $1 AND decided_at IS NULL
            AND ($7::text[] IS NULL OR EXISTS (
              SELECT 1 FROM run WHERE run.id = approval.run_id AND run.product_id = ANY($7::text[]) FOR SHARE
            ))
          RETURNING ${COLUMNS}`,
        [id, decidedAt.toISOString(), input.outcome, input.actor, input.role, input.rationale, projectIds ?? null],
      );
      const row = result.rows[0];
      const decided = row === undefined ? null : toRecord(row);
      if (decided !== null && audit !== undefined) {
        await appendChained(client, audit(decided));
      }
      await client.query('COMMIT');
      return decided;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async get(id: string): Promise<ApprovalRecord | null> {
    const result = await this.pool.query<ApprovalRow>(
      `SELECT ${COLUMNS} FROM approval WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    return row === undefined ? null : toRecord(row);
  }
}
