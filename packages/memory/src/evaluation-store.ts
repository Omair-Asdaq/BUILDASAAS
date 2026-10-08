import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

import type { ModelTier } from '@buildasaas/shared-types';

export interface PromptVersionInput {
  id: string;
  hash: string;
  template: string;
  modelTier: ModelTier;
}

export interface EvalRunInput {
  agent: string;
  caseId: string;
  agentVersion: string;
  passed: boolean;
  judgeScore?: number | null;
  rubricRef?: string | null;
  at?: string;
}

export interface AgentEvalTally {
  total: number;
  passed: number;
}

export class PostgresEvaluationStore {
  constructor(private readonly pool: Pool) {}

  async recordPromptVersion(input: PromptVersionInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO prompt_version (id, hash, template, model_tier)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET hash = EXCLUDED.hash, template = EXCLUDED.template, model_tier = EXCLUDED.model_tier`,
      [input.id, input.hash, input.template, input.modelTier],
    );
  }

  async recordEvalRun(input: EvalRunInput): Promise<string> {
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO eval_run (id, agent, case_id, agent_version, passed, judge_score, rubric_ref, at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        input.agent,
        input.caseId,
        input.agentVersion,
        input.passed,
        input.judgeScore ?? null,
        input.rubricRef ?? null,
        input.at ?? new Date().toISOString(),
      ],
    );
    return id;
  }

  async countByAgent(): Promise<Record<string, AgentEvalTally>> {
    const result = await this.pool.query<{ agent: string; total: string; passed: string }>(
      `SELECT agent, count(*)::text AS total, count(*) FILTER (WHERE passed)::text AS passed
       FROM eval_run GROUP BY agent ORDER BY agent`,
    );
    const tallies: Record<string, AgentEvalTally> = {};
    for (const row of result.rows) {
      tallies[row.agent] = { total: Number(row.total), passed: Number(row.passed) };
    }
    return tallies;
  }
}
