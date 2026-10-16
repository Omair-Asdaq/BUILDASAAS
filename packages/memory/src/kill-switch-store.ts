import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

import { appendChained } from './event-log.js';
import type { AppendEventInput } from './event-log.js';

export type KillSwitchScope = 'global' | 'product' | 'agent';

export interface KillSwitchRecord {
  id: string;
  scope: KillSwitchScope;
  scopeRef: string | null;
  enabled: boolean;
  reason: string;
  at: string;
}

export interface SetKillSwitchInput {
  scope: KillSwitchScope;
  scopeRef: string | null;
  enabled: boolean;
  reason: string;
}

interface KillSwitchRow {
  id: string;
  scope: KillSwitchScope;
  scope_ref: string | null;
  enabled: boolean;
  reason: string;
  at: Date;
}

function toRecord(row: KillSwitchRow): KillSwitchRecord {
  return {
    id: row.id,
    scope: row.scope,
    scopeRef: row.scope_ref,
    enabled: row.enabled,
    reason: row.reason,
    at: row.at.toISOString(),
  };
}

const SELECT = 'SELECT id, scope, scope_ref, enabled, reason, at FROM kill_switch';

export class PostgresKillSwitchStore {
  constructor(private readonly pool: Pool) {}

  /** Creates or replaces the switch for a given scope/ref. */
  async set(
    input: SetKillSwitchInput,
    audit?: (record: KillSwitchRecord) => AppendEventInput,
  ): Promise<KillSwitchRecord> {
    // Replace is DELETE-then-INSERT. Both must commit together: run them on one client inside a
    // transaction so a failed INSERT cannot leave the old, *enabled* switch silently deleted (which
    // would read as "no switch" and fail open — the exact state this table exists to prevent).
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'DELETE FROM kill_switch WHERE scope = $1 AND scope_ref IS NOT DISTINCT FROM $2',
        [input.scope, input.scopeRef],
      );
      const result = await client.query<KillSwitchRow>(
        `INSERT INTO kill_switch (id, scope, scope_ref, enabled, reason)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, scope, scope_ref, enabled, reason, at`,
        [randomUUID(), input.scope, input.scopeRef, input.enabled, input.reason],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('kill switch insert returned no row');
      }
      const record = toRecord(row);
      // Audited in the same transaction: a switch is never engaged or released without its record.
      if (audit !== undefined) {
        await appendChained(client, audit(record));
      }
      await client.query('COMMIT');
      return record;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async list(): Promise<KillSwitchRecord[]> {
    const result = await this.pool.query<KillSwitchRow>(`${SELECT} ORDER BY at DESC`);
    return result.rows.map((row) => toRecord(row));
  }

  async isEnabled(scope: KillSwitchScope, scopeRef: string | null): Promise<boolean> {
    const result = await this.pool.query<{ enabled: boolean }>(
      'SELECT enabled FROM kill_switch WHERE scope = $1 AND scope_ref IS NOT DISTINCT FROM $2 LIMIT 1',
      [scope, scopeRef],
    );
    return result.rows[0]?.enabled === true;
  }
}
