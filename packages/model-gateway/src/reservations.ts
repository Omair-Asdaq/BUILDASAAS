import type { ProviderId, RouteKey } from './types.js';

/**
 * What the gateway knows about one attempt **before** it reaches a provider: the route, the
 * reservation it is about to take, and — when the caller supplied them — the run and stage the
 * attempt belongs to. It deliberately carries no prompt, no system text and no credential: the hold
 * answers "how much may this route still spend", not "what was asked".
 *
 * Every number is an **estimate**, not a charge. `estimatedUsd` is `null` when the route has no
 * configured cost cap, because then no USD was reserved at all — the same distinction
 * `UnknownUsageRecord` makes, and not a zero.
 */
export interface ReservationHoldInput {
  /** `provider|model`, the identity the per-route cost cap is kept under. */
  route: RouteKey;
  provider: ProviderId;
  model: string;
  /** The token reservation taken before the call. */
  estimatedTokens: number;
  /** The USD reservation taken before the call, or `null` when no per-route cap was configured. */
  estimatedUsd: number | null;
  /** Attribution, when the caller named it on the request. Never sent to a provider. */
  runId?: string;
  stage?: string;
}

/** One stored hold. The id is the store's; everything else is what {@link ReservationHoldInput} said. */
export interface ReservationHold extends Omit<ReservationHoldInput, 'runId' | 'stage'> {
  id: string;
  runId: string | null;
  stage: string | null;
  /** When the hold was opened, as an ISO timestamp. */
  createdAt: string;
}

/** What a **known** outcome reported: the tokens used and the cost they price at. */
export interface ReservationSettlement {
  actualTokens: number;
  actualUsd: number;
}

/**
 * A durable destination for the gateway's pre-call reservations. **Optional, and absent by default**:
 * a gateway built without one behaves exactly as it did before this port existed, with its token and
 * per-route cost holds living only in that process.
 *
 * A hold is written before the provider attempt and settled or released afterwards when the outcome
 * is known. When the outcome is **unknown** — the provider may have processed the request and reported
 * nothing — the hold is left open on purpose: it is the only honest position, and a stale open hold
 * conservatively keeps the route's headroom reserved rather than restoring it.
 *
 * This is a **reservation, not an invoice**. It does not establish what a provider will bill, it does
 * not settle itself from a provider statement, and no method here is a claim of exactly-once
 * accounting: a process that dies between the provider call and `settle` leaves an open row.
 */
export interface ReservationStore {
  /** Writes the hold and returns its id. Awaited **before** the provider is called. */
  open(input: ReservationHoldInput): Promise<{ id: string }>;
  /**
   * Records a known outcome: the actual tokens and the cost they price at. The return value is not
   * used — a store may report whether the row was still open, as `PostgresReservationStore` does.
   */
  settle(id: string, actual: ReservationSettlement): void | Promise<unknown>;
  /** Returns a hold for an attempt that will not spend — it never reached the provider. */
  release(id: string): void | Promise<unknown>;
  /** Every hold still open, oldest first: what a restarting process must re-apply to its caps. */
  listOpen(): Promise<ReservationHold[]>;
}

/**
 * One line describing a hold-store failure, with any credential-bearing URL removed. A store (a
 * Postgres client) can fail with a message carrying its DSN, and a warning or an error raised to a
 * caller is not a place for a password.
 */
export function describeReservationStoreFailure(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"']+/gi, '<redacted-url>');
}
