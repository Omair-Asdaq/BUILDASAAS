import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

import type { TrustLabel } from '@buildasaas/shared-types';

import type { Contradiction, Evidence, KnowledgeItem, Provenance } from './lifecycle.js';

/** One line in the retrieval log. */
export interface RetrievalLogEntry {
  id: string;
  taskHash: string;
  itemId: string;
  role: string;
  tier: number;
  outcome: string;
  at: string;
}

/**
 * Persistence port for the layered knowledge model (§3.11). Only the orchestrator writes; this is
 * the storage boundary, with an in-memory implementation for tests/dry runs and a Postgres one.
 */
export interface MemoryGovernorStore {
  saveItem(item: KnowledgeItem): Promise<void>;
  getItem(id: string): Promise<KnowledgeItem | null>;
  /** Every row, for maintenance and feedback bookkeeping — not a read path served to an agent. */
  allItems(): Promise<KnowledgeItem[]>;
  /**
   * R62 — the project-scoped read. A row is visible when it belongs to the shared layers (`global`,
   * `external`) or to the given project. With no project id only the shared layers are returned, so
   * a read that forgot its project is served nothing extra and cannot leak across products.
   */
  scopedItems(projectId?: string): Promise<KnowledgeItem[]>;
  deleteItem(id: string): Promise<void>;
  saveContradiction(contradiction: Contradiction): Promise<void>;
  listContradictions(): Promise<Contradiction[]>;
  logRetrieval(entry: RetrievalLogEntry): Promise<void>;
  /** Batch write: one round-trip per retrieval instead of one per item (H3). */
  logRetrievalBatch(entries: readonly RetrievalLogEntry[]): Promise<void>;
  /**
   * Rule 12 — prune operational telemetry older than the window. Returns the rows removed.
   * The event log is the audit trail and is never pruned.
   */
  pruneRetrievalLog(olderThanDays: number, now?: number): Promise<number>;
}

/** Milliseconds in a day. */
const DAY_MS = 24 * 60 * 60 * 1000;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * R62 — the read invariant. Shared layers are everyone's; a `project`/`working` row belongs to its
 * project only, so a NULL `project_id` is visible to no scoped caller, and an unscoped read (no
 * project id) sees the shared layers alone.
 */
function visibleToProject(item: KnowledgeItem, projectId: string | undefined): boolean {
  if (item.layer === 'global' || item.layer === 'external') {
    return true;
  }
  return projectId !== undefined && item.projectId === projectId;
}

/** In-memory knowledge store for tests and dry runs. */
export class InMemoryKnowledgeStore implements MemoryGovernorStore {
  private readonly items = new Map<string, KnowledgeItem>();
  private readonly contradictions: Contradiction[] = [];
  readonly retrievalLog: RetrievalLogEntry[] = [];

  saveItem(item: KnowledgeItem): Promise<void> {
    this.items.set(item.id, clone(item));
    return Promise.resolve();
  }

  getItem(id: string): Promise<KnowledgeItem | null> {
    const item = this.items.get(id);
    return Promise.resolve(item === undefined ? null : clone(item));
  }

  allItems(): Promise<KnowledgeItem[]> {
    return Promise.resolve([...this.items.values()].map((item) => clone(item)));
  }

  scopedItems(projectId?: string): Promise<KnowledgeItem[]> {
    const visible = [...this.items.values()].filter((item) => visibleToProject(item, projectId));
    return Promise.resolve(visible.map((item) => clone(item)));
  }

  deleteItem(id: string): Promise<void> {
    this.items.delete(id);
    return Promise.resolve();
  }

  saveContradiction(contradiction: Contradiction): Promise<void> {
    this.contradictions.push(clone(contradiction));
    return Promise.resolve();
  }

  listContradictions(): Promise<Contradiction[]> {
    return Promise.resolve(this.contradictions.map((entry) => clone(entry)));
  }

  logRetrieval(entry: RetrievalLogEntry): Promise<void> {
    this.retrievalLog.push(clone(entry));
    return Promise.resolve();
  }

  logRetrievalBatch(entries: readonly RetrievalLogEntry[]): Promise<void> {
    for (const entry of entries) {
      this.retrievalLog.push(clone(entry));
    }
    return Promise.resolve();
  }

  pruneRetrievalLog(olderThanDays: number, now: number = Date.now()): Promise<number> {
    const cutoff = now - olderThanDays * DAY_MS;
    const kept = this.retrievalLog.filter((entry) => Date.parse(entry.at) >= cutoff);
    const removed = this.retrievalLog.length - kept.length;
    this.retrievalLog.length = 0;
    this.retrievalLog.push(...kept);
    return Promise.resolve(removed);
  }
}

interface ItemRow {
  id: string;
  layer: string;
  status: string;
  statement: string;
  topic: string;
  scope: string;
  confidence: number;
  project_id: string | null;
  provenance: Provenance;
  tags: string[] | null;
  retrieval_score: number;
  created_at: Date;
  last_verified_at: Date | null;
  superseded_by: string | null;
  deprecated: boolean;
  stale: boolean;
  content_hash: string;
  failure: KnowledgeItem['failure'];
  decision: KnowledgeItem['decision'];
}

interface EvidenceRow {
  item_id: string;
  kind: string;
  summary: string;
  provenance: Provenance | null;
  trust_label: TrustLabel;
  observed_at: Date;
}

const ITEM_COLUMNS = `id, layer, status, statement, topic, scope, confidence::float8 AS confidence,
  project_id, provenance, tags, retrieval_score::float8 AS retrieval_score, created_at,
  last_verified_at, superseded_by, deprecated, stale, content_hash, failure, decision`;

function toEvidence(row: EvidenceRow): Evidence {
  return {
    kind: row.kind,
    summary: row.summary,
    provenance: row.provenance,
    trustLabel: row.trust_label,
    observedAt: row.observed_at.toISOString(),
  };
}

function toItem(row: ItemRow, evidence: Evidence[]): KnowledgeItem {
  return {
    id: row.id,
    layer: row.layer as KnowledgeItem['layer'],
    status: row.status as KnowledgeItem['status'],
    statement: row.statement,
    topic: row.topic,
    scope: row.scope as KnowledgeItem['scope'],
    confidence: row.confidence,
    projectId: row.project_id,
    provenance: row.provenance,
    tags: row.tags ?? [],
    retrievalScore: row.retrieval_score,
    createdAt: row.created_at.toISOString(),
    lastVerifiedAt: row.last_verified_at === null ? null : row.last_verified_at.toISOString(),
    supersededBy: row.superseded_by,
    deprecated: row.deprecated,
    stale: row.stale,
    contentHash: row.content_hash,
    evidence,
    failure: row.failure,
    decision: row.decision,
  };
}

export class PostgresKnowledgeStore implements MemoryGovernorStore {
  constructor(private readonly pool: Pool) {}

  async saveItem(item: KnowledgeItem): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO knowledge_item
           (id, layer, status, statement, topic, scope, confidence, project_id, provenance, tags,
            retrieval_score, created_at, last_verified_at, superseded_by, deprecated, stale,
            content_hash, failure, decision)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         ON CONFLICT (id) DO UPDATE SET
           layer = EXCLUDED.layer,
           status = EXCLUDED.status,
           statement = EXCLUDED.statement,
           topic = EXCLUDED.topic,
           scope = EXCLUDED.scope,
           confidence = EXCLUDED.confidence,
           project_id = EXCLUDED.project_id,
           provenance = EXCLUDED.provenance,
           tags = EXCLUDED.tags,
           retrieval_score = EXCLUDED.retrieval_score,
           last_verified_at = EXCLUDED.last_verified_at,
           superseded_by = EXCLUDED.superseded_by,
           deprecated = EXCLUDED.deprecated,
           stale = EXCLUDED.stale,
           content_hash = EXCLUDED.content_hash,
           failure = EXCLUDED.failure,
           decision = EXCLUDED.decision`,
        [
          item.id,
          item.layer,
          item.status,
          item.statement,
          item.topic,
          item.scope,
          item.confidence,
          item.projectId,
          JSON.stringify(item.provenance),
          item.tags,
          item.retrievalScore,
          item.createdAt,
          item.lastVerifiedAt,
          item.supersededBy,
          item.deprecated,
          item.stale,
          item.contentHash,
          item.failure === null ? null : JSON.stringify(item.failure),
          item.decision === null ? null : JSON.stringify(item.decision),
        ],
      );

      await client.query('DELETE FROM knowledge_evidence WHERE item_id = $1', [item.id]);
      for (const evidence of item.evidence) {
        await client.query(
          `INSERT INTO knowledge_evidence (id, item_id, kind, summary, provenance, trust_label, observed_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [
            randomUUID(),
            item.id,
            evidence.kind,
            evidence.summary,
            evidence.provenance === null ? null : JSON.stringify(evidence.provenance),
            evidence.trustLabel,
            evidence.observedAt,
          ],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getItem(id: string): Promise<KnowledgeItem | null> {
    const result = await this.pool.query<ItemRow>(
      `SELECT ${ITEM_COLUMNS} FROM knowledge_item WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return null;
    }
    const evidence = await this.pool.query<EvidenceRow>(
      `SELECT item_id, kind, summary, provenance, trust_label, observed_at
       FROM knowledge_evidence WHERE item_id = $1 ORDER BY observed_at ASC`,
      [id],
    );
    return toItem(row, evidence.rows.map(toEvidence));
  }

  async allItems(): Promise<KnowledgeItem[]> {
    return this.selectItems('', []);
  }

  async scopedItems(projectId?: string): Promise<KnowledgeItem[]> {
    // R62 — the predicate is the invariant, and it is expressed once: shared layers always, project
    // layers only for the caller's project. With no project id the first branch alone remains, so an
    // unscoped read fails closed.
    const shared = `layer IN ('global','external')`;
    if (projectId === undefined) {
      return this.selectItems(`WHERE ${shared}`, []);
    }
    return this.selectItems(
      `WHERE ${shared} OR (layer IN ('working','project') AND project_id = $1)`,
      [projectId],
    );
  }

  private async selectItems(where: string, params: readonly unknown[]): Promise<KnowledgeItem[]> {
    const result = await this.pool.query<ItemRow>(
      `SELECT ${ITEM_COLUMNS} FROM knowledge_item ${where} ORDER BY created_at ASC`,
      [...params],
    );
    if (result.rows.length === 0) {
      return [];
    }
    const evidence = await this.pool.query<EvidenceRow>(
      `SELECT item_id, kind, summary, provenance, trust_label, observed_at
       FROM knowledge_evidence WHERE item_id = ANY($1) ORDER BY observed_at ASC`,
      [result.rows.map((row) => row.id)],
    );
    const byItem = new Map<string, Evidence[]>();
    for (const row of evidence.rows) {
      const list = byItem.get(row.item_id) ?? [];
      list.push(toEvidence(row));
      byItem.set(row.item_id, list);
    }
    return result.rows.map((row) => toItem(row, byItem.get(row.id) ?? []));
  }

  async deleteItem(id: string): Promise<void> {
    await this.pool.query('DELETE FROM knowledge_item WHERE id = $1', [id]);
  }

  async saveContradiction(contradiction: Contradiction): Promise<void> {
    await this.pool.query(
      `INSERT INTO knowledge_contradiction (id, a, b, resolution, conditions, rationale, at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        contradiction.id,
        contradiction.a,
        contradiction.b,
        contradiction.resolution,
        JSON.stringify(contradiction.conditions),
        contradiction.rationale,
        contradiction.at,
      ],
    );
  }

  async listContradictions(): Promise<Contradiction[]> {
    const result = await this.pool.query<{
      id: string;
      a: string;
      b: string;
      resolution: string;
      conditions: Contradiction['conditions'];
      rationale: string;
      at: Date;
    }>(
      `SELECT id, a, b, resolution, conditions, rationale, at FROM knowledge_contradiction ORDER BY at ASC`,
    );
    return result.rows.map((row) => ({
      id: row.id,
      a: row.a,
      b: row.b,
      resolution: row.resolution as Contradiction['resolution'],
      conditions: row.conditions,
      rationale: row.rationale,
      at: row.at.toISOString(),
    }));
  }

  async logRetrieval(entry: RetrievalLogEntry): Promise<void> {
    await this.pool.query(
      `INSERT INTO knowledge_retrieval_log (id, task_hash, item_id, role, tier, outcome, at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [entry.id, entry.taskHash, entry.itemId, entry.role, entry.tier, entry.outcome, entry.at],
    );
  }

  /** One multi-row INSERT instead of one statement per retrieved item (H3). */
  async logRetrievalBatch(entries: readonly RetrievalLogEntry[]): Promise<void> {
    if (entries.length === 0) {
      return;
    }
    const values: unknown[] = [];
    const tuples = entries.map((entry, index) => {
      const base = index * 7;
      values.push(entry.id, entry.taskHash, entry.itemId, entry.role, entry.tier, entry.outcome, entry.at);
      return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7})`;
    });
    await this.pool.query(
      `INSERT INTO knowledge_retrieval_log (id, task_hash, item_id, role, tier, outcome, at)
       VALUES ${tuples.join(', ')}`,
      values,
    );
  }

  async pruneRetrievalLog(olderThanDays: number, now: number = Date.now()): Promise<number> {
    const cutoff = new Date(now - olderThanDays * DAY_MS).toISOString();
    const result = await this.pool.query('DELETE FROM knowledge_retrieval_log WHERE at < $1', [cutoff]);
    return result.rowCount ?? 0;
  }
}
