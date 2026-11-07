import { randomUUID } from 'node:crypto';

import type { Concept, ConceptScore, Dissent } from '@buildasaas/concepts';
import type { Queryable } from './queryable.js';

export interface RankedConcept {
  conceptId: string;
  title: string;
  total: number;
}

/** Persists Phase 2 outputs (`docs/DATA-MODEL.md` §3): concepts, 13-axis scores, dissent. */
export class PostgresConceptStore {
  constructor(private readonly pool: Queryable) {}

  async saveConcept(concept: Concept): Promise<void> {
    await this.pool.query(
      `INSERT INTO concept (id, opportunity_id, title, value_prop, why_now, user_role, problem_ids, tam_usd, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, tam_usd = EXCLUDED.tam_usd`,
      [
        concept.id,
        concept.opportunityId,
        concept.title,
        concept.valueProp,
        concept.whyNow,
        concept.user,
        concept.problemIds,
        concept.tamUsd,
        concept.status,
      ],
    );
  }

  async saveScore(score: ConceptScore, id: string = randomUUID()): Promise<void> {
    await this.pool.query(
      `INSERT INTO concept_score (id, concept_id, axes, total, weights_version)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET axes = EXCLUDED.axes, total = EXCLUDED.total`,
      [id, score.conceptId, JSON.stringify(score.axes), score.total, score.weightsVersion],
    );
  }

  async saveDissent(dissent: Dissent, id: string = randomUUID()): Promise<void> {
    await this.pool.query(
      `INSERT INTO dissent (id, concept_id, critic, failure_modes, kill_criteria, disconfirming_evidence)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET failure_modes = EXCLUDED.failure_modes,
         kill_criteria = EXCLUDED.kill_criteria,
         disconfirming_evidence = EXCLUDED.disconfirming_evidence`,
      [
        id,
        dissent.conceptId,
        dissent.critic,
        JSON.stringify(dissent.failureModes),
        JSON.stringify(dissent.killCriteria),
        JSON.stringify(dissent.disconfirmingEvidence),
      ],
    );
  }

  async listRanked(limit = 20): Promise<RankedConcept[]> {
    const result = await this.pool.query<{ concept_id: string; title: string; total: string }>(
      `SELECT s.concept_id, c.title, s.total
       FROM concept_score s JOIN concept c ON c.id = s.concept_id
       ORDER BY s.total DESC LIMIT $1`,
      [Math.max(1, Math.floor(limit))],
    );
    return result.rows.map((row) => ({
      conceptId: row.concept_id,
      title: row.title,
      total: Number(row.total),
    }));
  }
}
