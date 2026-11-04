import type { Pool, PoolClient } from 'pg';

import { GENESIS_HASH, computeEventHash, sanitizePayload, verifyChain } from './chain.js';
import type { ChainVerification, ChainedEvent } from './chain.js';

export interface AppendEventInput {
  actor: string;
  type: string;
  payload: unknown;
  /** ISO-8601 string; defaults to now. Pass explicitly for deterministic tests. */
  at?: string;
}

export interface EventLog {
  append(input: AppendEventInput): Promise<ChainedEvent>;
  read(limit?: number): Promise<ChainedEvent[]>;
  verify(): Promise<ChainVerification>;
}

/** Advisory lock that serializes appends so a single canonical chain is produced. */
const CHAIN_LOCK_KEY = 0x6275696c & 0x7fffffff;

interface EventRow {
  seq: string;
  actor: string;
  type: string;
  payload: unknown;
  prev_hash: string;
  hash: string;
  at: Date;
}

function toChainedEvent(row: EventRow): ChainedEvent {
  return {
    seq: Number(row.seq),
    actor: row.actor,
    type: row.type,
    payload: row.payload,
    prevHash: row.prev_hash,
    hash: row.hash,
    at: row.at.toISOString(),
  };
}

function clampLimit(limit: number): number {
  return Math.min(Math.max(1, Math.trunc(limit)), 5000);
}

/**
 * Appends one event to the chain on `client`, which must already be inside a transaction. A store
 * whose mutation must be audited (an approval decision, a kill switch) calls this on its own client,
 * so the mutation and its audit record commit or roll back together — never one without the other.
 */
export async function appendChained(
  client: PoolClient,
  input: AppendEventInput,
): Promise<ChainedEvent> {
  // Normalize `at` at the boundary: the caller may pass any ISO-8601 shape (or none), but the value
  // that is hashed must equal the value that is persisted *and* read back. Postgres stores a
  // `timestamptz` and `row.at.toISOString()` returns millisecond-precision UTC, so a raw caller
  // string like `2026-01-01T00:00:00Z` would be hashed but read back as `…000Z` — a hash mismatch on
  // every read. Round-tripping through `Date` makes hash-input and storage identical.
  const at = new Date(input.at ?? Date.now()).toISOString();
  // Store the sanitized payload, so what is hashed (dangerous keys dropped by the hasher) is exactly
  // what is persisted and later re-hashed.
  const payload =
    input.payload === null || input.payload === undefined ? null : sanitizePayload(input.payload);
  await client.query('SELECT pg_advisory_xact_lock($1)', [CHAIN_LOCK_KEY]);

  const previous = await client.query<{ hash: string }>(
    'SELECT hash FROM event_log ORDER BY seq DESC LIMIT 1',
  );
  const prevHash = previous.rows[0]?.hash ?? GENESIS_HASH;
  const hash = computeEventHash(prevHash, { actor: input.actor, type: input.type, payload, at });

  const inserted = await client.query<{ seq: string }>(
    `INSERT INTO event_log (actor, type, payload, prev_hash, hash, at)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING seq`,
    [input.actor, input.type, JSON.stringify(payload), prevHash, hash, at],
  );
  const seq = Number(inserted.rows[0]?.seq ?? 0);
  // The tip moves with the append, in the same transaction, so it always names the real head.
  await client.query(
    `INSERT INTO event_log_tip (id, seq, hash) VALUES (1, $1, $2)
     ON CONFLICT (id) DO UPDATE SET seq = EXCLUDED.seq, hash = EXCLUDED.hash`,
    [seq, hash],
  );
  return { seq, actor: input.actor, type: input.type, payload, prevHash, hash, at };
}

export class PostgresEventLog implements EventLog {
  constructor(private readonly pool: Pool) {}

  async append(input: AppendEventInput): Promise<ChainedEvent> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const event = await appendChained(client, input);
      await client.query('COMMIT');
      return event;
    } catch (error) {
      // Don't let a failed rollback mask the original error: `.catch(() => {})` keeps the thrown cause.
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * The most recent `limit` events, in ascending order.
   *
   * This used to be `ORDER BY seq ASC LIMIT $1`, which returns the **oldest** window and therefore
   * silently hides recent activity once the log outgrows the limit: against a 1009-row log, tests
   * asserting on a run they had just written found nothing, and an operator would have seen the same
   * (audit R59). Pass an explicit large limit to read the whole chain — `verify` does.
   */
  async read(limit = 1000): Promise<ChainedEvent[]> {
    const result = await this.pool.query<EventRow>(
      `SELECT seq, actor, type, payload, prev_hash, hash, at
         FROM (SELECT * FROM event_log ORDER BY seq DESC LIMIT $1) AS recent
        ORDER BY seq ASC`,
      [limit],
    );
    return result.rows.map((row) => toChainedEvent(row));
  }

  /** One run's timeline: every event whose payload names `runId`, oldest first (index `event_log_run`). */
  async readByRun(runId: string, limit = 1000, projectIds?: readonly string[]): Promise<ChainedEvent[]> {
    const result = await this.pool.query<EventRow>(
      `SELECT seq, actor, type, payload, prev_hash, hash, at FROM event_log
        WHERE payload->>'runId' = $1
          ${projectIds === undefined ? '' : 'AND EXISTS (SELECT 1 FROM run WHERE run.id = $1 AND run.product_id = ANY($3::text[]))'}
        ORDER BY seq ASC
        LIMIT $2`,
      projectIds === undefined ? [runId, clampLimit(limit)] : [runId, clampLimit(limit), projectIds],
    );
    return result.rows.map((row) => toChainedEvent(row));
  }

  readByRunScoped(runId: string, projectIds: readonly string[], limit = 1000): Promise<ChainedEvent[]> {
    return this.readByRun(runId, limit, projectIds);
  }

  /**
   * Events after `seq`, oldest first — a live tail resumes from the last sequence it delivered, so a
   * reconnect neither replays nor skips anything. `type` narrows to one event type.
   */
  async readSince(seq: number, limit = 200, type?: string): Promise<ChainedEvent[]> {
    const result = await this.pool.query<EventRow>(
      `SELECT seq, actor, type, payload, prev_hash, hash, at FROM event_log
        WHERE seq > $1 AND ($3::text IS NULL OR type = $3)
        ORDER BY seq ASC
        LIMIT $2`,
      [Math.max(0, Math.trunc(seq)), clampLimit(limit), type ?? null],
    );
    return result.rows.map((row) => toChainedEvent(row));
  }

  async verify(): Promise<ChainVerification> {
    // The **whole** chain, in one statement. `read()` takes a window, and verifying a window would
    // report a truncated chain as broken — or, with an oldest-first window, miss the recent rows
    // entirely (R59). A single SELECT is one consistent snapshot, so appends during the read cannot
    // produce a false verdict. The trade-off is memory: the chain is held in full.
    //
    // The same snapshot also carries the tip recorded by every append (`event_log_tip`), which is
    // passed as the anchor. Without it a deleted tail would still verify — the remaining rows form a
    // valid prefix — and `max(seq)` cannot stand in for it, because deleting the tail lowers it too.
    // Reading the tip in the same statement keeps the anchor consistent with the rows.
    const result = await this.pool.query<
      EventRow & { tip_seq: string | null; tip_hash: string | null }
    >(
      `SELECT seq, actor, type, payload, prev_hash, hash, at,
              (SELECT seq FROM event_log_tip WHERE id = 1) AS tip_seq,
              (SELECT hash FROM event_log_tip WHERE id = 1) AS tip_hash
         FROM event_log ORDER BY seq ASC`,
    );
    const events = result.rows.map((row) => toChainedEvent(row));
    const first = result.rows[0];
    if (first === undefined) {
      return verifyChain(events);
    }
    // Rows without a tip means the tip itself was removed: that is tampering, not "unanchored".
    if (first.tip_seq === null || first.tip_hash === null) {
      return { valid: false, brokenAtSeq: null };
    }
    return verifyChain(events, { lastSeq: Number(first.tip_seq), lastHash: first.tip_hash });
  }
}
