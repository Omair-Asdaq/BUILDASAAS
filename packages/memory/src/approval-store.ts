import type { Pool } from 'pg';

import type { ApprovalOutcome, ApprovalRecord } from '@buildasaas/approvals';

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
  };
}

const COLUMNS =
  'id, run_id, stage_id, gate_key, operations, required_roles, raised_at, decided_at, outcome, actor, role, rationale, latency_ms';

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

  async get(id: string): Promise<ApprovalRecord | null> {
    const result = await this.pool.query<ApprovalRow>(`SELECT ${COLUMNS} FROM approval WHERE id = $1`, [
      id,
    ]);
    const row = result.rows[0];
    return row === undefined ? null : toRecord(row);
  }
}
