import type { ModelTier } from '@buildasaas/shared-types';

import type { ProviderId, RouteKey } from './types.js';

/**
 * Why an invoked provider attempt's usage is unknown.
 *
 * The distinction matters to whoever reads the record: `'usage-not-reported'` means the provider
 * answered and its own body carried no usable usage; `'attempt-failed'` means no answer was read, so
 * the provider may or may not have processed the request; the two stream reasons mean the attempt was
 * cut short after it was invoked.
 */
export type UnknownUsageReason =
  /** The provider answered, but the response carried no usable usage (missing, invalid or unreadable). */
  | 'usage-not-reported'
  /** The attempt failed after it was invoked with no reported usage: a dropped connection, a timeout, a 5xx. */
  | 'attempt-failed'
  /** The caller's abort ended an attempt that was already in flight; what the provider did is unknown. */
  | 'caller-aborted'
  /** A stream ended without its final usage event, or the caller stopped reading it partway. */
  | 'stream-terminated';

/**
 * One invoked provider attempt whose usage the provider did not report.
 *
 * Every number in it is an **estimate or a hold**, never a charge: `estimatedTokens` is the token
 * reservation the gateway took before the call and `estimatedUsd` the cost reservation, which is
 * `null` unless a per-route cost cap was configured. Neither is a provider invoice, and neither is
 * added to the priced ledger — an attempt the provider may have processed is recorded as unknown, not
 * as a cheap one.
 */
export interface UnknownUsageRecord {
  provider: ProviderId;
  model: string;
  /** The route the attempt was made against: `provider|model`. */
  route: RouteKey;
  /** The tier the request was routed for. */
  tier: ModelTier;
  reason: UnknownUsageReason;
  /** The token reservation taken before the call. An estimate, not a measurement. */
  estimatedTokens: number;
  /** The cost reservation taken before the call, or `null` when no per-route cap was configured. */
  estimatedUsd: number | null;
  latencyMs: number;
  promptVersion: string | null;
  /**
   * Attribution, when the caller supplied it on the request (`CompletionRequest.runId`/`stage`). It is
   * what makes a durable record answer "which run is unaccounted for", and it is never sent to a
   * provider.
   */
  runId?: string;
  stage?: string;
  /** When the gateway observed the attempt end, as an ISO timestamp from the gateway's own clock. */
  at: string;
}

/**
 * A destination for unknown-usage records. **Optional, and absent by default**: a gateway configured
 * without one behaves exactly as it did before this port existed (an in-memory ledger record and a
 * warning).
 *
 * A sink is a *record*, not a hold: the token and cost reservations stay in the gateway's process and a
 * restart still forgets them. The gateway awaits `record` so a failure is attributable, and a failure
 * is only a warning — it never changes the call's outcome, never suppresses the in-memory record and
 * never turns an estimate into a known cost.
 */
export interface UnknownUsageSink {
  record(attempt: UnknownUsageRecord): void | Promise<unknown>;
}

/**
 * One line describing a sink failure for the warning, with any credential-bearing URL removed. A sink
 * (a Postgres store) can fail with a message carrying its DSN; a warning in the log is not a place for
 * a password.
 */
export function describeUnknownUsageSinkFailure(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"']+/gi, '<redacted-url>');
}
