import type { Pool, PoolClient } from 'pg';

import { appendChained } from './event-log.js';
import type { AppendEventInput } from './event-log.js';

/** The event type the worker's alert sink appends (`apps/worker/src/index.ts`). */
export const ALERT_EVENT_TYPE = 'alert.raised';

export interface AlertRecord {
  /** The `event_log.seq` of the `alert.raised` row — the alert's identity. */
  seq: number;
  at: string;
  /** The alert as the sink recorded it. */
  alert: unknown;
  ackedBy: string | null;
  ackedAt: string | null;
}

export interface ListAlertsFilter {
  unackedOnly?: boolean;
  /** 1–1000, default 100. */
  limit?: number;
}

/** `not-found` covers a seq that exists but is not an alert: only alerts can be acknowledged. */
export type AckOutcome = 'acked' | 'already-acked' | 'not-found';

interface AlertRow {
  seq: string;
  at: Date;
  payload: unknown;
  acked_by: string | null;
  acked_at: Date | null;
}

/**
 * Alerts read from the hash-chained log, and the operator's acknowledgements of them. An ack is its
 * own row (migration `0016_control_plane`); the chain is never rewritten to mark an alert seen.
 */
export class PostgresAlertStore {
  constructor(private readonly pool: Pool) {}

  /** Newest first. */
  async list(filter: ListAlertsFilter = {}): Promise<AlertRecord[]> {
    const limit = Math.min(Math.max(1, Math.trunc(filter.limit ?? 100)), 1000);
    const result = await this.pool.query<AlertRow>(
      `SELECT e.seq, e.at, e.payload, a.acked_by, a.acked_at
         FROM event_log e
         LEFT JOIN alert_ack a ON a.alert_seq = e.seq
        WHERE e.type = $1 AND (NOT $2::boolean OR a.alert_seq IS NULL)
        ORDER BY e.seq DESC
        LIMIT $3`,
      [ALERT_EVENT_TYPE, filter.unackedOnly === true, limit],
    );
    return result.rows.map((row) => ({
      seq: Number(row.seq),
      at: row.at.toISOString(),
      alert: row.payload,
      ackedBy: row.acked_by,
      ackedAt: row.acked_at === null ? null : row.acked_at.toISOString(),
    }));
  }

  async ack(
    seq: number,
    actor: string,
    audit?: (outcome: AckOutcome) => AppendEventInput,
  ): Promise<AckOutcome> {
    // The ack and its audit record (written only when this call acked it) commit together.
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const outcome = await this.ackOn(client, seq, actor);
      if (outcome === 'acked' && audit !== undefined) {
        await appendChained(client, audit(outcome));
      }
      await client.query('COMMIT');
      return outcome;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  private async ackOn(client: PoolClient, seq: number, actor: string): Promise<AckOutcome> {
    const result = await client.query<{ outcome: AckOutcome }>(
      `WITH target AS (
         SELECT seq FROM event_log WHERE seq = $1 AND type = $2
       ), inserted AS (
         INSERT INTO alert_ack (alert_seq, acked_by)
         SELECT seq, $3 FROM target
         ON CONFLICT (alert_seq) DO NOTHING
         RETURNING alert_seq
       )
       SELECT CASE
         WHEN EXISTS (SELECT 1 FROM inserted) THEN 'acked'
         WHEN EXISTS (SELECT 1 FROM target) THEN 'already-acked'
         ELSE 'not-found'
       END AS outcome`,
      [seq, ALERT_EVENT_TYPE, actor],
    );
    return result.rows[0]?.outcome ?? 'not-found';
  }
}
