import type { Pool } from 'pg';

import { appendChained } from './event-log.js';
import type { AppendEventInput } from './event-log.js';

import type { ApprovalOutcome, ApprovalRecord } from '@buildasaas/approvals';

export interface DecideApprovalInput {
  outcome: Exclude<ApprovalOutcome, 'escalated'>;
  actor: string;
  role: string | null;
  rationale: string;
  /** Present only for a `revise` decision: what the human wants changed. */
  feedback?: string;
  /** Present only for an `edit-plan` decision: the plan text the human authored. */
  planText?: string;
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
  latency_ms: number | null;
  /** Only selected by the single-record read; see `SINGLE_COLUMNS`. */
  feedback?: string | null;
  plan_text?: string | null;
}

function toRecord(row: ApprovalRow): ApprovalRecord {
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
    latencyMs: row.latency_ms,
    // Absent rather than `null` when the row did not select them: the list queries do not, and a
    // `feedback: undefined` key appearing on every listed approval would be a shape change for nothing.
    ...(row.feedback === undefined ? {} : { feedback: row.feedback }),
    ...(row.plan_text === undefined ? {} : { planText: row.plan_text }),
  };
}

const COLUMNS =
  'id, run_id, stage_id, gate_key, operations, required_roles, raised_at, decided_at, outcome, actor, role, rationale, latency_ms';

/**
 * The list queries' columns, plus the two that can be long. Only the single-record read selects them: an
 * inbox or a history of a thousand approvals would otherwise carry a thousand plans, and nothing that
 * lists approvals shows them.
 */
const SINGLE_COLUMNS = `${COLUMNS}, feedback, plan_text`;

export class PostgresApprovalStore {
  constructor(private readonly pool: Pool) {}

  async record(record: ApprovalRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO approval (${COLUMNS})
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (id) DO UPDATE SET
         decided_at = EXCLUDED.decided_at,
         outcome = EXCLUDED.outcome,
         actor = EXCLUDED.actor,
         role = EXCLUDED.role,
         rationale = EXCLUDED.rationale,
         latency_ms = EXCLUDED.latency_ms`,
      [
        record.id,
        record.runId,
        record.stageId,
        record.gateKey,
        JSON.stringify(record.operations),
        record.requiredRoles,
        new Date(record.raisedAt).toISOString(),
        record.decidedAt === null ? null : new Date(record.decidedAt).toISOString(),
        record.outcome,
        record.actor,
        record.role,
        record.rationale,
        record.latencyMs,
      ],
    );
  }

  async listByRun(runId: string): Promise<ApprovalRecord[]> {
    const result = await this.pool.query<ApprovalRow>(
      `SELECT ${COLUMNS} FROM approval WHERE run_id = $1 ORDER BY raised_at ASC`,
      [runId],
    );
    return result.rows.map((row) => toRecord(row));
  }

  /** Every undecided approval, oldest first — the operator's inbox (index `approval_pending`). */
  async listPending(limit = 200): Promise<ApprovalRecord[]> {
    const result = await this.pool.query<ApprovalRow>(
      `SELECT ${COLUMNS} FROM approval WHERE decided_at IS NULL ORDER BY raised_at ASC LIMIT $1`,
      [Math.min(Math.max(1, Math.trunc(limit)), 1000)],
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
   * `record` cannot give that guarantee — it upserts, so a second decision would overwrite the first.
   * Authorization (`authorizeDecision`) is the caller's job and must happen before this call.
   */
  async decide(
    id: string,
    input: DecideApprovalInput,
    audit?: (decided: ApprovalRecord) => AppendEventInput,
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
                feedback = $7, plan_text = $8,
                latency_ms = GREATEST(0, (EXTRACT(EPOCH FROM ($2::timestamptz - raised_at)) * 1000)::integer)
          WHERE id = $1 AND decided_at IS NULL
          RETURNING ${SINGLE_COLUMNS}`,
        [
          id,
          decidedAt.toISOString(),
          input.outcome,
          input.actor,
          input.role,
          input.rationale,
          input.feedback ?? null,
          input.planText ?? null,
        ],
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
      `SELECT ${SINGLE_COLUMNS} FROM approval WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    return row === undefined ? null : toRecord(row);
  }
}
