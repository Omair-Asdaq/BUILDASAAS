import type { CacheKind } from './cache.js';
import type { ProviderId } from './types.js';

/** One recorded model call (`model_call` in `docs/DATA-MODEL.md`). */
export interface ModelCallEntry {
  provider: ProviderId;
  model: string;
  tokensIn: number;
  tokensOut: number;
  cached: boolean;
  /** How this call was served; `cached` is derived from `cacheKind !== 'none'`. */
  cacheKind: CacheKind;
  /** Cost the provider would have charged for this response, had it been generated here. */
  savedUsd: number;
  savedTokensIn: number;
  savedTokensOut: number;
  latencyMs: number;
  costUsd: number;
  promptVersion: string | null;
}

/** Single source of truth for the back-compat `cached` flag: derived from `cacheKind`. */
export function cachedFromKind(kind: CacheKind): boolean {
  return kind !== 'none';
}

export interface CostLedger {
  record(entry: ModelCallEntry): void;
  hits(): number;
  misses(): number;
  hitRate(): number;
  savedUsd(): number;
  savedTokens(): number;
}

export class InMemoryCostLedger implements CostLedger {
  readonly entries: ModelCallEntry[] = [];

  record(entry: ModelCallEntry): void {
    this.entries.push(entry);
  }

  totalUsd(): number {
    return this.entries.reduce((sum, entry) => sum + entry.costUsd, 0);
  }

  totalTokens(): number {
    return this.entries.reduce((sum, entry) => sum + entry.tokensIn + entry.tokensOut, 0);
  }

  hits(): number {
    return this.entries.filter((entry) => entry.cacheKind !== 'none').length;
  }

  misses(): number {
    return this.entries.filter((entry) => entry.cacheKind === 'none').length;
  }

  hitRate(): number {
    return this.entries.length === 0 ? 0 : this.hits() / this.entries.length;
  }

  /** Savings are additive: they are never folded into `totalUsd()`. */
  savedUsd(): number {
    return this.entries.reduce((sum, entry) => sum + entry.savedUsd, 0);
  }

  savedTokens(): number {
    return this.entries.reduce((sum, entry) => sum + entry.savedTokensIn + entry.savedTokensOut, 0);
  }
}
