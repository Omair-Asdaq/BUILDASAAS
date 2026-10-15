import type { Pool } from 'pg';

import type { PolicyDecisionRecord, PolicyResult } from '@buildasaas/shared-types';

export interface PolicyDecisionStore {
  record(decision: PolicyDecisionRecord): Promise<void>;
  countByAction(): Promise<Record<string, number>>;
  recent(limit?: number): Promise<PolicyDecisionRecord[]>;
}

interface DecisionRow {
  id: string;
  actor: string;
  action: string;
  resource: string;
  result: PolicyResult;
  reason: string;
  context: Record<string, unknown> | null;
  at: Date;
}

function toRecord(row: DecisionRow): PolicyDecisionRecord {
  return {
    id: row.id,
    actor: row.actor,
    action: row.action,
    resource: row.resource,
    result: row.result,
    reason: row.reason,
    context: row.context,
    at: row.at.toISOString(),
  };
}

export class PostgresPolicyDecisionStore implements PolicyDecisionStore {
  constructor(private readonly pool: Pool) {}

  async record(decision: PolicyDecisionRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO policy_decision (id, actor, action, resource, result, reason, context, at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        decision.id,
        decision.actor,
        decision.action,
        decision.resource,
        decision.result,
        decision.reason,
        decision.context === null ? null : JSON.stringify(decision.context),
        decision.at,
      ],
    );
  }

  async countByAction(): Promise<Record<string, number>> {
    const result = await this.pool.query<{ action: string; total: string }>(
      'SELECT action, count(*)::text AS total FROM policy_decision GROUP BY action ORDER BY action',
    );
    const counts: Record<string, number> = {};
    for (const row of result.rows) {
      counts[row.action] = Number(row.total);
    }
    return counts;
  }

  async recent(limit = 20): Promise<PolicyDecisionRecord[]> {
    const result = await this.pool.query<DecisionRow>(
      `SELECT id, actor, action, resource, result, reason, context, at
       FROM policy_decision ORDER BY at DESC LIMIT $1`,
      // Clamp: a zero, fractional or negative page size is not meaningful and a non-integer would be
      // rejected by Postgres; fall back to at least one row.
      [Math.max(1, Math.floor(limit))],
    );
    return result.rows.map((row) => toRecord(row));
  }
}
