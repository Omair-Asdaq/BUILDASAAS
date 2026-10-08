import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

import type { TrustLabel } from '@buildasaas/shared-types';

export interface ProvenanceRecord {
  id: string;
  artifactId: string;
  sourceKind: string;
  sourceUrl: string | null;
  ingestedAt: string;
  taint: TrustLabel;
}

export interface ProvenanceInput {
  artifactId: string;
  sourceKind: string;
  sourceUrl?: string | null;
  taint: TrustLabel;
  ingestedAt?: string;
}

interface ProvenanceRow {
  id: string;
  artifact_id: string;
  source_kind: string;
  source_url: string | null;
  ingested_at: Date;
  taint: TrustLabel;
}

function toRecord(row: ProvenanceRow): ProvenanceRecord {
  return {
    id: row.id,
    artifactId: row.artifact_id,
    sourceKind: row.source_kind,
    sourceUrl: row.source_url,
    ingestedAt: row.ingested_at.toISOString(),
    taint: row.taint,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PostgresProvenanceStore {
  constructor(private readonly pool: Pool) {}

  async record(input: ProvenanceInput): Promise<ProvenanceRecord> {
    const result = await this.pool.query<ProvenanceRow>(
      `INSERT INTO provenance (id, artifact_id, source_kind, source_url, ingested_at, taint)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, artifact_id, source_kind, source_url, ingested_at, taint`,
      [
        randomUUID(),
        input.artifactId,
        input.sourceKind,
        input.sourceUrl ?? null,
        input.ingestedAt ?? new Date().toISOString(),
        input.taint,
      ],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('provenance insert returned no row');
    }
    return toRecord(row);
  }

  /**
   * The taint a provenance record was **written** with, or `null` when there is no such record.
   *
   * This is the read side of the trust-resolver port (`RunExecutorDeps.resolveProvenance`,
   * `AgentMeshOptions.resolveProvenance`): trust is resolved from what was recorded, so a caller cannot
   * declare its own authority (R18–R20). Without a reader that port had no implementation anywhere in
   * the repository, which made the boundary untestable end to end.
   *
   * A malformed id returns `null` rather than raising: the column is a uuid, and a caller passing a
   * non-uuid string is asking about a record that cannot exist, not reporting a database fault.
   */
  async taintOf(provenanceId: string): Promise<TrustLabel | null> {
    if (!UUID.test(provenanceId)) {
      return null;
    }
    const rows = await this.pool.query<Pick<ProvenanceRow, 'taint'>>(
      'SELECT taint FROM provenance WHERE id = $1',
      [provenanceId],
    );
    return rows.rows[0]?.taint ?? null;
  }
}
