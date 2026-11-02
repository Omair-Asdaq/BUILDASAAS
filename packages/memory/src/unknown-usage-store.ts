import type { Pool } from 'pg';

/**
 * A read's page size when the caller does not ask for one. The read is bounded because the table is
 * append-only and grows with every unknown attempt: an unbounded `SELECT` over it would be the same
 * mistake the write path exists to make visible.
 */
export const DEFAULT_UNKNOWN_USAGE_LIMIT = 100;

/** The largest page a caller may ask for. */
export const MAX_UNKNOWN_USAGE_LIMIT = 1000;

/**
 * One invoked provider attempt whose usage was not reported, as the gateway describes it to an
 * `UnknownUsageSink`.
 *
 * Structural on purpose: the gateway has no `pg` dependency and this store has no dependency on the
 * gateway, so the two meet on this shape rather than on a shared class.
 */
export interface UnknownUsageInput {
  provider: string;
  model: string;
  /** `provider|model`. */
  route: string;
  tier: string;
  /** `usage-not-reported` | `attempt-failed` | `caller-aborted` | `stream-terminated`. */
  reason: string;
  /** The token reservation taken before the call — an estimate, not a measurement. */
  estimatedTokens: number;
  /** The cost reservation, or `null` when no per-route cost cap was configured. Never an invoice. */
  estimatedUsd: number | null;
  latencyMs: number;
  promptVersion: string | null;
  runId?: string | null;
  stage?: string | null;
  /** When the gateway observed the attempt end; the database clock when absent. */
  at?: string;
}

export interface UnknownUsageEntry {
  id: string;
  provider: string;
  model: string;
  route: string;
  tier: string;
  reason: string;
  estimatedTokens: number;
  estimatedUsd: number | null;
  latencyMs: number;
  promptVersion: string | null;
  runId: string | null;
  stage: string | null;
  /** ISO timestamp. */
  at: string;
}

export interface UnknownUsageQuery {
  /** Page size: defaults to {@link DEFAULT_UNKNOWN_USAGE_LIMIT}, capped at {@link MAX_UNKNOWN_USAGE_LIMIT}. */
  limit?: number;
  /** Only the records attributed to this run. */
  runId?: string;
}

interface UnknownUsageRow {
  id: string;
  provider: string;
  model: string;
  route: string;
  tier: string;
  reason: string;
  estimated_tokens: number;
  estimated_usd: string | null;
  latency_ms: number;
  prompt_version: string | null;
  run_id: string | null;
  stage: string | null;
  at: Date;
}

const COLUMNS =
  'id, provider, model, route, tier, reason, estimated_tokens, estimated_usd, latency_ms, ' +
  'prompt_version, run_id, stage, at';

function toEntry(row: UnknownUsageRow): UnknownUsageEntry {
  return {
    id: row.id,
    provider: row.provider,
    model: row.model,
    route: row.route,
    tier: row.tier,
    reason: row.reason,
    estimatedTokens: row.estimated_tokens,
    // `numeric` comes back as a string so no precision is lost on the way through a JS number; the
    // value is a reservation upper bound, so the conversion is for reading, not for arithmetic.
    estimatedUsd: row.estimated_usd === null ? null : Number(row.estimated_usd),
    latencyMs: row.latency_ms,
    promptVersion: row.prompt_version,
    runId: row.run_id,
    stage: row.stage,
    at: row.at.toISOString(),
  };
}

/**
 * The durable record of provider attempts whose usage nobody reported (FA-024).
 *
 * `record` is written through the gateway's optional `unknownUsageSink`; it is a **record**, not a
 * hold — the reservation the gateway took stays in that process and a restart still forgets it. The
 * table is append-only in code: there is no update and no delete here, and how long an unaccounted
 * attempt is kept is an operator's decision, not an automatic rule.
 *
 * This class deliberately has no dependency on `@buildasaas/model-gateway`: `UnknownUsageInput` is
 * structurally the gateway's `UnknownUsageRecord`, so the wiring needs no adapter and the gateway keeps
 * no `pg` dependency.
 */
export class PostgresUnknownUsageStore {
  constructor(private readonly pool: Pool) {}

  /** Writes one attempt and returns the stored row, so a caller can see what a restart will read. */
  async record(input: UnknownUsageInput): Promise<UnknownUsageEntry> {
    const result = await this.pool.query<UnknownUsageRow>(
      `INSERT INTO model_unknown_usage
         (provider, model, route, tier, reason, estimated_tokens, estimated_usd, latency_ms,
          prompt_version, run_id, stage, at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, COALESCE($12::timestamptz, now()))
       RETURNING ${COLUMNS}`,
      [
        input.provider,
        input.model,
        input.route,
        input.tier,
        input.reason,
        input.estimatedTokens,
        input.estimatedUsd,
        input.latencyMs,
        input.promptVersion,
        input.runId ?? null,
        input.stage ?? null,
        input.at ?? null,
      ],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('model_unknown_usage insert returned no row');
    }
    return toEntry(row);
  }

  /** The newest records first, paged. `limit` is required to be a sane positive integer. */
  async list(query: UnknownUsageQuery = {}): Promise<UnknownUsageEntry[]> {
    const limit = query.limit ?? DEFAULT_UNKNOWN_USAGE_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_UNKNOWN_USAGE_LIMIT) {
      throw new RangeError(
        `limit must be an integer between 1 and ${MAX_UNKNOWN_USAGE_LIMIT} (got ${String(limit)})`,
      );
    }
    const result =
      query.runId === undefined
        ? await this.pool.query<UnknownUsageRow>(
            `SELECT ${COLUMNS} FROM model_unknown_usage ORDER BY at DESC, id DESC LIMIT $1`,
            [limit],
          )
        : await this.pool.query<UnknownUsageRow>(
            `SELECT ${COLUMNS} FROM model_unknown_usage WHERE run_id = $1 ORDER BY at DESC, id DESC LIMIT $2`,
            [query.runId, limit],
          );
    return result.rows.map((row) => toEntry(row));
  }
}
