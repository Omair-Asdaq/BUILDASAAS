import type { CacheKind } from './cache.js';
import type { ProviderId } from './types.js';

/** One recorded model call (`model_call` in `docs/DATA-MODEL.md`). */
export interface ModelCallEntry {
  provider: ProviderId;
  model: string;
  tokensIn: number;
  tokensOut: number;
  /**
   * The reasoning tokens the provider reported beside `completion_tokens`, or `null` when it reported
   * no breakdown. Already included in `tokensOut` (and priced as output) — recorded on its own so a
   * reasoning-heavy call is not invisible in the ledger.
   */
  reasoningTokens: number | null;
  /** Of `tokensIn`, the tokens the provider served from its own prompt cache (cheaper input). */
  cachedTokensIn?: number;
  cached: boolean;
  /** How this call was served; `cached` is derived from `cacheKind !== 'none'`. */
  cacheKind: CacheKind;
  /**
   * Whether the call produced a completion. An attempt that failed *after* the provider answered is
   * recorded as `'failed'` too, so the tokens a retry was charged for are visible rather than lost.
   */
  outcome: 'succeeded' | 'failed';
  /** Cost the provider would have charged for this response, had it been generated here. */
  savedUsd: number | null;
  savedTokensIn: number;
  savedTokensOut: number;
  latencyMs: number;
  costUsd: number | null;
  promptVersion: string | null;
}

/** Single source of truth for the back-compat `cached` flag: derived from `cacheKind`. */
export function cachedFromKind(kind: CacheKind): boolean {
  return kind !== 'none';
}

/** A provider attempt whose actual usage and charge were not reported. Estimates are not invoices. */
export interface UnknownUsageAttempt {
  provider: ProviderId;
  model: string;
  estimatedTokens: number;
  estimatedUsd: number | null;
  latencyMs: number;
  promptVersion: string | null;
}

export interface CostLedger {
  record(entry: ModelCallEntry): void;
  /** Optional for external ledgers; the gateway also warns when usage is unknown. */
  recordUnknown?(entry: UnknownUsageAttempt): void;
  hits(): number;
  misses(): number;
  hitRate(): number;
  savedUsd(): number | null;
  savedTokens(): number;
}

export class InMemoryCostLedger implements CostLedger {
  readonly entries: ModelCallEntry[] = [];
  readonly unknownUsage: UnknownUsageAttempt[] = [];

  record(entry: ModelCallEntry): void {
    this.entries.push(entry);
  }

  recordUnknown(entry: UnknownUsageAttempt): void {
    this.unknownUsage.push(entry);
  }

  /** Null if any attempt was unpriced or its usage was unknown. */
  totalUsd(): number | null {
    if (this.unknownUsage.length > 0 || this.entries.some((entry) => entry.costUsd === null)) return null;
    return this.entries.reduce((sum, entry) => sum + (entry.costUsd ?? 0), 0);
  }

  // A failed attempt is a spend record, not a cache outcome, so it is excluded from the hit rate.
  hits(): number {
    return this.entries.filter((entry) => entry.outcome === 'succeeded' && entry.cacheKind !== 'none')
      .length;
  }

  misses(): number {
    return this.entries.filter((entry) => entry.outcome === 'succeeded' && entry.cacheKind === 'none')
      .length;
  }

  hitRate(): number {
    // Over succeeded calls only: a failed attempt is a spend record, not a cache miss.
    const succeeded = this.hits() + this.misses();
    return succeeded === 0 ? 0 : this.hits() / succeeded;
  }

  /** Savings are additive: they are never folded into `totalUsd()`. */
  savedUsd(): number | null {
    if (this.entries.some((entry) => entry.savedUsd === null)) return null;
    return this.entries.reduce((sum, entry) => sum + (entry.savedUsd ?? 0), 0);
  }

  savedTokens(): number {
    return this.entries.reduce((sum, entry) => sum + entry.savedTokensIn + entry.savedTokensOut, 0);
  }
}
