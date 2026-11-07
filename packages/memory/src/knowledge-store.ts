import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

import type { TrustLabel } from '@buildasaas/shared-types';

import { KNOWLEDGE_SCOPES } from './lifecycle.js';
import type { Contradiction, Evidence, KnowledgeItem, Provenance } from './lifecycle.js';
import type { RetrievalEmbedder } from './types.js';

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
  /**
   * R62 — the single-row read applies the same visibility rule as {@link scopedItems}: shared layers
   * (`global`, `external`) are everyone's, and a `project`/`working` row is returned only when its
   * project matches the caller's. With no project id only the shared layers are returned, so an
   * unscoped read fails closed.
   */
  getItem(id: string, projectId?: string): Promise<KnowledgeItem | null>;
  /**
   * The caller's own rows, fetched by id in one round-trip (feedback bookkeeping names the items it
   * just retrieved). Being keyed by id — which the caller obtained from a scoped read — this bypasses
   * the layer predicate, so it must never be fed ids from an unscoped source.
   */
  getItems(ids: readonly string[]): Promise<KnowledgeItem[]>;
  /** Every row, for maintenance and feedback bookkeeping — not a read path served to an agent. */
  allItems(): Promise<KnowledgeItem[]>;
  /**
   * R62 — the project-scoped read. A row is visible when it belongs to the shared layers (`global`,
   * `external`) or to the given project. With no project id only the shared layers are returned, so
   * a read that forgot its project is served nothing extra and cannot leak across products.
   */
  scopedItems(projectId?: string): Promise<KnowledgeItem[]>;
  /**
   * Vectors for ids that came from a scoped read, keyed by item id. Optional: an in-memory or
   * lexical-only store has none, and retrieval then falls back to lexical relevance.
   */
  vectorsFor?(
    ids: readonly string[],
    model: string,
    dimensions?: number,
  ): Promise<Map<string, number[]>>;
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

  getItem(id: string, projectId?: string): Promise<KnowledgeItem | null> {
    const item = this.items.get(id);
    if (item === undefined || !visibleToProject(item, projectId)) {
      return Promise.resolve(null);
    }
    return Promise.resolve(clone(item));
  }

  getItems(ids: readonly string[]): Promise<KnowledgeItem[]> {
    const wanted = new Set(ids);
    const found = [...this.items.values()].filter((item) => wanted.has(item.id));
    return Promise.resolve(found.map((item) => clone(item)));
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

/** The DB columns are plain `text`; a value outside the union is rejected rather than cast blindly. */
const LAYERS: readonly string[] = ['working', 'project', 'global', 'external'];
const STATUSES: readonly string[] = [
  'evidence',
  'project_candidate',
  'project_knowledge',
  'global_candidate',
  'global_knowledge',
  'superseded',
  'deprecated',
];

function asLayer(value: string): KnowledgeItem['layer'] {
  if (!LAYERS.includes(value)) {
    throw new Error(`knowledge: unknown layer '${value}' read from the database`);
  }
  return value as KnowledgeItem['layer'];
}

function asStatus(value: string): KnowledgeItem['status'] {
  if (!STATUSES.includes(value)) {
    throw new Error(`knowledge: unknown status '${value}' read from the database`);
  }
  return value as KnowledgeItem['status'];
}

function asScope(value: string): KnowledgeItem['scope'] {
  if (!KNOWLEDGE_SCOPES.includes(value as KnowledgeItem['scope'])) {
    throw new Error(`knowledge: unknown scope '${value}' read from the database`);
  }
  return value as KnowledgeItem['scope'];
}

function toItem(row: ItemRow, evidence: Evidence[]): KnowledgeItem {
  return {
    id: row.id,
    layer: asLayer(row.layer),
    status: asStatus(row.status),
    statement: row.statement,
    topic: row.topic,
    scope: asScope(row.scope),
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

export interface PostgresKnowledgeStoreOptions {
  /** When present, item writes are embedded best-effort and retrieval can use vector recall. */
  embedder?: RetrievalEmbedder;
  /** Observes an embedding failure without failing the item write or leaking the item text. */
  onEmbeddingError?: (error: Error) => void;
}

export class PostgresKnowledgeStore implements MemoryGovernorStore {
  constructor(
    private readonly pool: Pool,
    private readonly options: PostgresKnowledgeStoreOptions = {},
  ) {}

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
      // One multi-row INSERT for all evidence rows, not one round-trip per row.
      if (item.evidence.length > 0) {
        const values: unknown[] = [];
        const tuples = item.evidence.map((evidence, index) => {
          const base = index * 7;
          values.push(
            randomUUID(),
            item.id,
            evidence.kind,
            evidence.summary,
            evidence.provenance === null ? null : JSON.stringify(evidence.provenance),
            evidence.trustLabel,
            evidence.observedAt,
          );
          return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7})`;
        });
        await client.query(
          `INSERT INTO knowledge_evidence (id, item_id, kind, summary, provenance, trust_label, observed_at)
           VALUES ${tuples.join(', ')}`,
          values,
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    // The item is durable before the embedding is attempted. Memory is advisory: a provider outage
    // must not roll back a knowledge write, and the next save/backfill can embed it again.
    await this.embedItem(item);
  }

  /** Best-effort vector write. Never throws: an item without a vector is ranked lexically. */
  private async embedItem(item: KnowledgeItem): Promise<void> {
    const embedder = this.options.embedder;
    if (embedder === undefined) {
      return;
    }
    try {
      const vector = await embedder.embed(`${item.statement}\n${item.topic}\n${item.tags.join(' ')}`);
      if (vector.length !== embedder.dimensions || vector.some((v) => !Number.isFinite(v))) {
        throw new Error(`embedder returned ${String(vector.length)} dims, expected ${String(embedder.dimensions)}`);
      }
      const table =
        embedder.dimensions === 384 ? 'knowledge_embedding_local' : 'knowledge_embedding';
      await this.pool.query(
        `INSERT INTO ${table} (item_id, model, dims, vector)
         VALUES ($1,$2,$3,$4::vector)
         ON CONFLICT (item_id, model) DO UPDATE SET dims = EXCLUDED.dims, vector = EXCLUDED.vector`,
        [item.id, embedder.model, embedder.dimensions, `[${vector.join(',')}]`],
      );
    } catch (error) {
      this.options.onEmbeddingError?.(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  async vectorsFor(
    ids: readonly string[],
    model: string,
    dimensions = 1536,
  ): Promise<Map<string, number[]>> {
    if (ids.length === 0) {
      return new Map();
    }
    const table =
      dimensions === 384 ? 'knowledge_embedding_local' : 'knowledge_embedding';
    const result = await this.pool.query<{ item_id: string; vector: string }>(
      `SELECT item_id, vector::text AS vector FROM ${table}
       WHERE item_id = ANY($1::uuid[]) AND model = $2`,
      [ids, model],
    );
    const vectors = new Map<string, number[]>();
    for (const row of result.rows) {
      const parsed = row.vector
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map((entry) => Number(entry));
      if (parsed.length > 0 && parsed.every((entry) => Number.isFinite(entry))) {
        vectors.set(row.item_id, parsed);
      }
    }
    return vectors;
  }

  async getItem(id: string, projectId?: string): Promise<KnowledgeItem | null> {
    // R62 — the same visibility rule `scopedItems` applies, expressed once: shared layers are
    // everyone's, and an unowned project layer is invisible to any caller.
    const shared = `layer IN ('global','external')`;
    const where =
      projectId === undefined
        ? `id = $1 AND ${shared}`
        : `id = $1 AND (${shared} OR (layer IN ('working','project') AND project_id = $2))`;
    const params = projectId === undefined ? [id] : [id, projectId];
    const result = await this.pool.query<ItemRow>(
      `SELECT ${ITEM_COLUMNS} FROM knowledge_item WHERE ${where}`,
      params,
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

  /** Batch read by id — one item query and one evidence query, instead of a full-corpus scan. */
  async getItems(ids: readonly string[]): Promise<KnowledgeItem[]> {
    if (ids.length === 0) {
      return [];
    }
    return this.selectItems('WHERE id = ANY($1)', [ids]);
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
