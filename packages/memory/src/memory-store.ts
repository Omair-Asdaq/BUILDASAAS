import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

import { containsPii } from './pii.js';
import { PostgresProvenanceStore } from './provenance-store.js';
import { VECTOR_DIMS } from './types.js';
import type { MemoryRecord, MemorySearchResult, MemoryStore, RememberInput } from './types.js';

interface MemoryRow {
  id: string;
  kind: 'episodic' | 'semantic' | 'procedural';
  summary: string;
  source_run_id: string | null;
  provenance_ref: string | null;
  trust_label: 'trusted' | 'untrusted';
  pii: boolean;
  ttl_at: Date | null;
  consolidated_from: string[] | null;
  created_at: Date;
}

function toRecord(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    kind: row.kind,
    summary: row.summary,
    sourceRunId: row.source_run_id,
    provenanceRef: row.provenance_ref,
    trustLabel: row.trust_label,
    pii: row.pii,
    ttlAt: row.ttl_at === null ? null : row.ttl_at.toISOString(),
    consolidatedFrom: row.consolidated_from ?? [],
    createdAt: row.created_at.toISOString(),
  };
}

function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`;
}

export class PostgresMemoryStore implements MemoryStore {
  constructor(private readonly pool: Pool) {}

  /** The taint a `provenance` row was written with; `null` when there is no such row. */
  private async resolvedTaint(provenanceId: string): Promise<'trusted' | 'untrusted' | null> {
    return new PostgresProvenanceStore(this.pool).taintOf(provenanceId);
  }

  async remember(input: RememberInput): Promise<MemoryRecord> {
    const provenanceRef = input.provenanceRef ?? null;

    if (input.kind === 'procedural') {
      // Procedural memory is the authoritative, reusable layer, so a claim of `trusted` must be backed
      // by a provenance record this deployment wrote **as trusted** — the same rule the executor and
      // the mesh apply (R18–R20). Requiring only that an id is present let a caller promote a record
      // whose provenance was recorded untrusted, with the label supplied by the caller being the whole
      // gate. The reference's own taint decides, not the caller's claim about it.
      if (input.trustLabel !== 'trusted' || provenanceRef === null) {
        throw new Error('refusing to write procedural memory from untrusted or unattributed content');
      }
      const taint = await this.resolvedTaint(provenanceRef);
      if (taint !== 'trusted') {
        throw new Error(
          `refusing to write procedural memory: provenance '${provenanceRef}' is ${taint ?? 'not recorded'}, and procedural memory requires a trusted provenance`,
        );
      }
    }

    if (input.embedding !== undefined && input.embedding.length !== VECTOR_DIMS) {
      throw new Error(`embedding dimension ${input.embedding.length} != expected ${VECTOR_DIMS}`);
    }

    const id = randomUUID();
    const pii = containsPii(input.summary);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query<MemoryRow>(
        `INSERT INTO memory (id, kind, summary, source_run_id, provenance_ref, trust_label, pii, ttl_at, project_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, kind, summary, source_run_id, provenance_ref, trust_label, pii, ttl_at, consolidated_from, created_at`,
        [
          id,
          input.kind,
          input.summary,
          input.sourceRunId ?? null,
          provenanceRef,
          input.trustLabel,
          pii,
          input.ttlAt ?? null,
          input.projectId ?? null,
        ],
      );

      if (input.embedding !== undefined) {
        await client.query(
          `INSERT INTO embedding (id, memory_id, vector, model, dims)
           VALUES ($1, $2, $3::vector, $4, $5)`,
          [randomUUID(), id, toVectorLiteral(input.embedding), input.embeddingModel ?? 'unknown', input.embedding.length],
        );
      }

      await client.query('COMMIT');
      const row = inserted.rows[0];
      if (row === undefined) {
        throw new Error('memory insert returned no row');
      }
      return toRecord(row);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * One record by id. R62 — scoped like {@link search} and {@link recent}: with a project id only
   * that project's rows match, and without one the read fails closed to rows that belong to no
   * project, so `get` cannot leak another product's memory.
   */
  async get(id: string, projectId?: string): Promise<MemoryRecord | null> {
    const scope = projectId === undefined ? 'project_id IS NULL' : 'project_id = $2';
    const params: unknown[] = [id];
    if (projectId !== undefined) {
      params.push(projectId);
    }
    const result = await this.pool.query<MemoryRow>(
      `SELECT id, kind, summary, source_run_id, provenance_ref, trust_label, pii, ttl_at, consolidated_from, created_at
       FROM memory WHERE id = $1 AND ${scope}`,
      params,
    );
    const row = result.rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async search(embedding: number[], limit = 10, projectId?: string): Promise<MemorySearchResult[]> {
    if (embedding.length !== VECTOR_DIMS) {
      throw new Error(`embedding dimension ${embedding.length} != expected ${VECTOR_DIMS}`);
    }
    // R62 — the scope is part of the query, never a post-filter: an omitted project fails closed to
    // rows that belong to no project.
    const scope = projectId === undefined ? 'm.project_id IS NULL' : 'm.project_id = $3';
    const params: unknown[] = [toVectorLiteral(embedding), limit];
    if (projectId !== undefined) {
      params.push(projectId);
    }
    const result = await this.pool.query<MemoryRow & { distance: number }>(
      `SELECT m.id, m.kind, m.summary, m.source_run_id, m.provenance_ref, m.trust_label, m.pii,
              m.ttl_at, m.consolidated_from, m.created_at,
              e.vector <=> $1::vector AS distance
       FROM memory m
       JOIN embedding e ON e.memory_id = m.id
       WHERE ${scope}
       ORDER BY e.vector <=> $1::vector
       LIMIT $2`,
      params,
    );
    return result.rows.map((row) => ({ ...toRecord(row), distance: row.distance }));
  }

  async recent(limit = 10, projectId?: string): Promise<MemoryRecord[]> {
    const scope = projectId === undefined ? 'project_id IS NULL' : 'project_id = $2';
    const params: unknown[] = [limit];
    if (projectId !== undefined) {
      params.push(projectId);
    }
    const result = await this.pool.query<MemoryRow>(
      `SELECT id, kind, summary, source_run_id, provenance_ref, trust_label, pii, ttl_at, consolidated_from, created_at
       FROM memory WHERE ${scope} ORDER BY created_at DESC LIMIT $1`,
      params,
    );
    return result.rows.map((row) => toRecord(row));
  }
}
