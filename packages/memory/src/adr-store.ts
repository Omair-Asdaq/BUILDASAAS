import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

export type AdrStatus = 'proposed' | 'accepted' | 'superseded';

export interface AdrInput {
  number: number;
  title: string;
  status: AdrStatus;
  context: string;
  decision: string;
  consequences: string;
  alternatives?: string[];
}

export interface AdrRecord extends Required<AdrInput> {
  id: string;
  createdAt: string;
}

interface AdrRow {
  id: string;
  number: number;
  title: string;
  status: AdrStatus;
  context: string;
  decision: string;
  consequences: string;
  alternatives: string[];
  created_at: Date;
}

function toRecord(row: AdrRow): AdrRecord {
  return {
    id: row.id,
    number: row.number,
    title: row.title,
    status: row.status,
    context: row.context,
    decision: row.decision,
    consequences: row.consequences,
    alternatives: row.alternatives,
    createdAt: row.created_at.toISOString(),
  };
}

export class PostgresAdrStore {
  constructor(private readonly pool: Pool) {}

  async record(input: AdrInput): Promise<AdrRecord> {
    const result = await this.pool.query<AdrRow>(
      `INSERT INTO adr (id, number, title, status, context, decision, consequences, alternatives)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, number, title, status, context, decision, consequences, alternatives, created_at`,
      [
        randomUUID(),
        input.number,
        input.title,
        input.status,
        input.context,
        input.decision,
        input.consequences,
        JSON.stringify(input.alternatives ?? []),
      ],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('adr insert returned no row');
    }
    return toRecord(row);
  }
}
