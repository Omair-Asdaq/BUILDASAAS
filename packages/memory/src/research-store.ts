import { randomUUID } from 'node:crypto';

import type { Queryable } from './queryable.js';
import type {
  EvidenceBundle,
  Opportunity,
  Problem,
  RawDoc,
  Signal,
  Source,
} from '@buildasaas/research';

interface OpportunityRow {
  id: string;
  title: string;
  problem_ids: string[];
  score: string;
  evidence_refs: string[];
}

/** Persists the Phase 1 knowledge-plane outputs (`docs/DATA-MODEL.md` §3). */
export class PostgresResearchStore {
  constructor(private readonly pool: Queryable) {}

  async saveSource(source: Source): Promise<void> {
    await this.pool.query(
      `INSERT INTO source (id, category, url, reliability) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET category = EXCLUDED.category, url = EXCLUDED.url, reliability = EXCLUDED.reliability`,
      [source.id, source.category, source.url, source.reliability],
    );
  }

  async saveRawDoc(doc: RawDoc): Promise<void> {
    // Idempotency is keyed on the content, not the row id: `content_hash` is UNIQUE, so a re-fetch of
    // the same document arrives with a fresh id but the same hash. Conflicting on `id` would let that
    // second insert raise a duplicate-key error on `content_hash` instead of being the no-op it is.
    await this.pool.query(
      `INSERT INTO raw_doc (id, source_id, url, content_hash, content, fetched_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (content_hash) DO NOTHING`,
      [doc.id, doc.sourceId, doc.url, doc.contentHash, doc.content, new Date(doc.fetchedAt).toISOString()],
    );
  }

  async saveProblem(problem: Problem): Promise<void> {
    await this.pool.query(
      `INSERT INTO problem (id, summary, frequency, severity, embedding, evidence_refs)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE SET frequency = EXCLUDED.frequency, severity = EXCLUDED.severity`,
      [problem.id, problem.summary, problem.frequency, problem.severity, JSON.stringify(problem.embedding), problem.evidenceRefs],
    );
  }

  /**
   * `id` is optional so a phase writer can supply a deterministic id (run + problem + rubric) and
   * make a redelivered persist stage an update rather than a duplicate row. Without it, the id is a
   * fresh UUID and the insert is not repeatable by design.
   */
  async saveSignal(signal: Signal, id: string = randomUUID()): Promise<void> {
    await this.pool.query(
      `INSERT INTO signal (id, problem_id, axes, score, rubric_version)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET axes = EXCLUDED.axes, score = EXCLUDED.score`,
      [id, signal.problemId, JSON.stringify(signal.axes), signal.score, signal.rubricVersion],
    );
  }

  async saveOpportunity(opportunity: Opportunity): Promise<void> {
    await this.pool.query(
      `INSERT INTO opportunity (id, title, problem_ids, score, evidence_refs)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET score = EXCLUDED.score, title = EXCLUDED.title`,
      [opportunity.id, opportunity.title, opportunity.problemIds, opportunity.score, opportunity.evidenceRefs],
    );
  }

  async saveEvidenceBundle(bundle: EvidenceBundle, id: string = randomUUID()): Promise<void> {
    await this.pool.query(
      `INSERT INTO evidence_bundle (id, opportunity_id, claims) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET claims = EXCLUDED.claims`,
      [id, bundle.opportunityId, JSON.stringify(bundle.claims)],
    );
  }

  async listOpportunities(limit = 20): Promise<Opportunity[]> {
    // Clamp: a LIMIT of 0, a fraction or a negative is not a meaningful page size, and Postgres
    // rejects a non-integer. Fail to at least one row rather than passing the value straight through.
    const result = await this.pool.query<OpportunityRow>(
      `SELECT id, title, problem_ids, score, evidence_refs
       FROM opportunity ORDER BY score DESC LIMIT $1`,
      [Math.max(1, Math.floor(limit))],
    );
    return result.rows.map((row) => ({
      id: row.id,
      title: row.title,
      problemIds: row.problem_ids,
      score: Number(row.score),
      evidenceRefs: row.evidence_refs,
    }));
  }
}
