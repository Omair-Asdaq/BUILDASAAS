import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { appendChained } from './event-log.js';
import type { AppendEventInput } from './event-log.js';

/**
 * The providers the gateway can route to, mirrored here so a stored route can be narrowed back to a
 * `provider|model` key without importing the gateway. This store has no dependency on
 * `@buildasaas/model-gateway` (the gateway has no `pg` dependency either); the two meet on these
 * shapes, exactly as `PostgresUnknownUsageStore` meets the gateway's `UnknownUsageSink`.
 *
 * The same union is asserted by the table's `model_reservation_hold_provider_check` constraint, so a
 * row outside it cannot exist to be read back.
 */
export const RESERVATION_PROVIDERS = ['anthropic', 'openai', 'google', 'local'] as const;

export type ReservationProvider = (typeof RESERVATION_PROVIDERS)[number];

/** `provider|model`: the identity a per-route cost cap is kept under. */
export type ReservationRoute = `${ReservationProvider}|${string}`;

/**
 * A hold's life: opened before the attempt, then settled or released once the outcome is known. The
 * same three values are asserted by the table's `model_reservation_hold_status_check` constraint.
 */
export const RESERVATION_STATUSES = ['open', 'settled', 'released'] as const;

export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** What an operator's read of the holds narrows to. Both bounds are validated before any SQL runs. */
export interface ReservationHoldFilter {
  /** One status, or every status when absent. */
  status?: ReservationStatus;
  /** 1–1000; 200 when absent. */
  limit?: number;
  /** Non-negative; 0 when absent. */
  offset?: number;
}

/** The most rows one read may return, and the page size a caller that names none gets. */
export const RESERVATION_LIST_MAX_LIMIT = 1_000;
export const RESERVATION_LIST_DEFAULT_LIMIT = 200;

/** What the gateway knows before a provider attempt — never a prompt and never a credential. */
export interface ReservationHoldInput {
  /** `provider|model`, and it must agree with `provider` and `model`. */
  route: ReservationRoute;
  provider: ReservationProvider;
  model: string;
  /** The token reservation taken before the call. An estimate, not a measurement. */
  estimatedTokens: number;
  /** The USD reservation, or `null` when no per-route cost cap was configured. Never an invoice. */
  estimatedUsd: number | null;
  runId?: string | null;
  stage?: string | null;
}

/** One hold as stored: what was reserved, what happened to it, and what the provider reported. */
export interface ReservationHoldEntry {
  id: string;
  route: ReservationRoute;
  provider: ReservationProvider;
  model: string;
  estimatedTokens: number;
  estimatedUsd: number | null;
  runId: string | null;
  stage: string | null;
  status: ReservationStatus;
  /** The tokens the provider reported, or `null` while the outcome is unknown. */
  actualTokens: number | null;
  /** The cost those tokens price at, or `null` while the outcome is unknown. */
  actualUsd: number | null;
  /** ISO timestamp. */
  createdAt: string;
  /** ISO timestamp of the settle or release, `null` while the hold is open. */
  settledAt: string | null;
}

/** What a known outcome reported. Both values are required: a settled row says what happened. */
export interface ReservationSettlementInput {
  actualTokens: number;
  actualUsd: number;
}

interface ReservationRow {
  id: string;
  route: string;
  provider: string;
  model: string;
  estimated_tokens: number;
  estimated_usd: string | null;
  run_id: string | null;
  stage: string | null;
  status: string;
  actual_tokens: number | null;
  actual_usd: string | null;
  created_at: Date;
  settled_at: Date | null;
}

const COLUMNS =
  'id, route, provider, model, estimated_tokens, estimated_usd, run_id, stage, status, ' +
  'actual_tokens, actual_usd, created_at, settled_at';

/** A finite, non-negative count. A NaN or a negative is a bug being written to the database. */
function assertCount(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer (got ${String(value)})`);
  }
}

/** A finite, non-negative amount of USD, or `null` when the caller has no amount to state. */
function assertUsd(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(
      `${name} must be a finite, non-negative number of USD (got ${String(value)})`,
    );
  }
}

function isProvider(value: string): value is ReservationProvider {
  return (RESERVATION_PROVIDERS as readonly string[]).includes(value);
}

function isStatus(value: string): value is ReservationStatus {
  return (RESERVATION_STATUSES as readonly string[]).includes(value);
}

/**
 * The read's bounds, refused before a statement is built. A limit outside 1–1000 or a negative offset
 * is a caller bug, and answering it with a silently clamped page would hide the bug behind a short
 * list an operator reads as "that is everything".
 */
function assertFilter(filter: ReservationHoldFilter): {
  status: ReservationStatus | undefined;
  limit: number;
  offset: number;
} {
  const { status, limit, offset } = filter;
  if (status !== undefined && !isStatus(status)) {
    throw new RangeError(`status is not a known reservation status: '${String(status)}'`);
  }
  const boundedLimit = limit ?? RESERVATION_LIST_DEFAULT_LIMIT;
  if (
    !Number.isInteger(boundedLimit) ||
    boundedLimit < 1 ||
    boundedLimit > RESERVATION_LIST_MAX_LIMIT
  ) {
    throw new RangeError(
      `limit must be an integer between 1 and ${String(RESERVATION_LIST_MAX_LIMIT)} (got ${String(limit)})`,
    );
  }
  const boundedOffset = offset ?? 0;
  if (!Number.isInteger(boundedOffset) || boundedOffset < 0) {
    throw new RangeError(`offset must be a non-negative integer (got ${String(offset)})`);
  }
  return { status, limit: boundedLimit, offset: boundedOffset };
}

/**
 * The stored row as the gateway's shapes. Both directions are validated: a column the schema cannot
 * hold is refused here rather than converted, because a hold is used for arithmetic on headroom.
 */
function toEntry(row: ReservationRow): ReservationHoldEntry {
  if (!isProvider(row.provider)) {
    throw new RangeError(
      `model_reservation_hold.provider is not a known provider: '${row.provider}'`,
    );
  }
  const provider = row.provider;
  const route: ReservationRoute = `${provider}|${row.model}`;
  if (row.route !== route) {
    throw new RangeError(
      `model_reservation_hold.route '${row.route}' does not agree with provider/model '${route}'`,
    );
  }
  if (!isStatus(row.status)) {
    throw new RangeError(`model_reservation_hold.status is not a known status: '${row.status}'`);
  }
  const estimatedUsd = row.estimated_usd === null ? null : Number(row.estimated_usd);
  if (estimatedUsd !== null) {
    assertUsd(estimatedUsd, 'estimated_usd');
  }
  const actualUsd = row.actual_usd === null ? null : Number(row.actual_usd);
  if (actualUsd !== null) {
    assertUsd(actualUsd, 'actual_usd');
  }
  if (row.actual_tokens !== null) {
    assertCount(row.actual_tokens, 'actual_tokens');
  }
  assertCount(row.estimated_tokens, 'estimated_tokens');
  return {
    id: row.id,
    route,
    provider,
    model: row.model,
    estimatedTokens: row.estimated_tokens,
    estimatedUsd,
    runId: row.run_id,
    stage: row.stage,
    status: row.status,
    actualTokens: row.actual_tokens,
    actualUsd,
    createdAt: row.created_at.toISOString(),
    settledAt: row.settled_at === null ? null : row.settled_at.toISOString(),
  };
}

/**
 * The durable reservation hold (readiness gap 7 residual, FA-024, migration
 * `0025_model_reservation_hold`).
 *
 * The gateway opens a hold before each provider attempt through its optional `reservations` store,
 * then settles it when the provider reported usage or releases it when the attempt never reached the
 * provider. An attempt whose outcome is **unknown** keeps its hold open on purpose: the provider may
 * have processed it, so the money is not handed back. That is what makes a restart recoverable — the
 * worker lists the open holds at boot and re-applies them to its per-route cost caps.
 *
 * It is a **reservation, not an invoice**: `estimated_*` is what the gateway reserved, `actual_*` is
 * what the provider reported, and neither is established against a provider's own statement. No method
 * here is exactly-once accounting: a process that dies after the provider call and before `settle`
 * leaves an open row, and settling is only idempotent in the sense that a row leaves `open` once.
 */
export class PostgresReservationStore {
  constructor(private readonly pool: Pool) {}

  /** Writes a hold and returns its id. Called before the provider attempt, so it must be durable. */
  async open(input: ReservationHoldInput): Promise<{ id: string }> {
    if (!isProvider(input.provider)) {
      throw new RangeError(`unknown provider '${String(input.provider)}'`);
    }
    const provider = input.provider;
    if (input.route !== `${provider}|${input.model}`) {
      throw new RangeError(
        `route '${input.route}' does not agree with provider/model '${provider}|${input.model}'`,
      );
    }
    if (input.model.trim() === '') {
      throw new RangeError('model must be a non-empty string');
    }
    assertCount(input.estimatedTokens, 'estimatedTokens');
    if (input.estimatedUsd !== null) {
      assertUsd(input.estimatedUsd, 'estimatedUsd');
    }
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO model_reservation_hold
         (id, route, provider, model, estimated_tokens, estimated_usd, run_id, stage)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        input.route,
        provider,
        input.model,
        input.estimatedTokens,
        input.estimatedUsd,
        input.runId ?? null,
        input.stage ?? null,
      ],
    );
    return { id };
  }

  /**
   * Records a known outcome. Only an open hold is settled, so a second settle is a no-op rather than a
   * rewrite: `false` means the row was not open any more (a duplicate settle, or a release got there
   * first). It never throws for an unknown id, because a duplicate write after a crash is expected.
   */
  async settle(id: string, actual: ReservationSettlementInput): Promise<boolean> {
    assertCount(actual.actualTokens, 'actualTokens');
    assertUsd(actual.actualUsd, 'actualUsd');
    const result = await this.pool.query(
      `UPDATE model_reservation_hold
          SET status = 'settled', actual_tokens = $2, actual_usd = $3, settled_at = now()
        WHERE id = $1 AND status = 'open'`,
      [id, actual.actualTokens, actual.actualUsd],
    );
    return result.rowCount === 1;
  }

  /** Returns a hold for an attempt that never reached the provider. Only an open hold is released. */
  async release(id: string): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE model_reservation_hold
          SET status = 'released', settled_at = now()
        WHERE id = $1 AND status = 'open'`,
      [id],
    );
    return result.rowCount === 1;
  }

  /** Operator transitions and their audit record commit or roll back together. */
  async settleWithAudit(
    id: string,
    actual: ReservationSettlementInput,
    audit: (hold: ReservationHoldEntry) => AppendEventInput,
  ): Promise<ReservationHoldEntry | null> {
    assertCount(actual.actualTokens, 'actualTokens');
    assertUsd(actual.actualUsd, 'actualUsd');
    return this.transitionWithAudit(id, actual, audit);
  }

  async releaseWithAudit(
    id: string,
    audit: (hold: ReservationHoldEntry) => AppendEventInput,
  ): Promise<ReservationHoldEntry | null> {
    return this.transitionWithAudit(id, null, audit);
  }

  private async transitionWithAudit(
    id: string,
    actual: ReservationSettlementInput | null,
    audit: (hold: ReservationHoldEntry) => AppendEventInput,
  ): Promise<ReservationHoldEntry | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query<ReservationRow>(
        actual === null
          ? `UPDATE model_reservation_hold SET status = 'released', settled_at = now()
              WHERE id = $1 AND status = 'open' RETURNING ${COLUMNS}`
          : `UPDATE model_reservation_hold SET status = 'settled', actual_tokens = $2, actual_usd = $3, settled_at = now()
              WHERE id = $1 AND status = 'open' RETURNING ${COLUMNS}`,
        actual === null ? [id] : [id, actual.actualTokens, actual.actualUsd],
      );
      const row = result.rows[0];
      if (row === undefined) {
        await client.query('COMMIT');
        return null;
      }
      const hold = toEntry(row);
      await appendChained(client, audit(hold));
      await client.query('COMMIT');
      return hold;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Every hold still open, oldest first — the read a restarting process makes before it spends.
   *
   * Unpaged on purpose: a hold is written once per attempt that has no known outcome yet, and the
   * answer is used to reduce headroom, so a page would silently under-reserve. It is also the smaller
   * side of the table: settled and released rows are not read.
   */
  async listOpen(): Promise<ReservationHoldEntry[]> {
    const result = await this.pool.query<ReservationRow>(
      `SELECT ${COLUMNS} FROM model_reservation_hold
        WHERE status = 'open' ORDER BY created_at ASC, id ASC`,
    );
    return result.rows.map((row) => toEntry(row));
  }

  /**
   * The operator's read: the holds themselves, oldest first, optionally one status and one page.
   *
   * This is the paged counterpart of `listOpen`, and the difference is the caller. `listOpen` is a
   * recovery read that must not miss a row, so it stays unpaged; this one is a worklist a human walks,
   * so it takes a bounded page and says so in its arguments rather than truncating silently. The order
   * is `(created_at, id)`, the same one `listOpen` uses, so the two agree about which hold is oldest
   * even when two rows share a timestamp.
   *
   * It reads; it changes nothing. A stale hold stays stale until an operator settles or releases it.
   */
  async list(filter: ReservationHoldFilter = {}): Promise<ReservationHoldEntry[]> {
    const bounds = assertFilter(filter);
    const params: unknown[] = [];
    const where = bounds.status === undefined ? '' : 'WHERE status = $1';
    if (bounds.status !== undefined) {
      params.push(bounds.status);
    }
    params.push(bounds.limit, bounds.offset);
    const result = await this.pool.query<ReservationRow>(
      `SELECT ${COLUMNS} FROM model_reservation_hold ${where}
        ORDER BY created_at ASC, id ASC
        LIMIT $${String(params.length - 1)} OFFSET $${String(params.length)}`,
      params,
    );
    return result.rows.map((row) => toEntry(row));
  }

  /** One hold as stored, or `null` — what a test (or an operator) reads to see how it ended. */
  async get(id: string): Promise<ReservationHoldEntry | null> {
    const result = await this.pool.query<ReservationRow>(
      `SELECT ${COLUMNS} FROM model_reservation_hold WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    return row === undefined ? null : toEntry(row);
  }
}
