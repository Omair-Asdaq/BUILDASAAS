import { createHash } from 'node:crypto';

import { TtlLruCache } from './cache.js';
import type { CacheStats, TtlLruCacheOptions } from './cache.js';
import type { ProviderId } from './types.js';

/** Distinguish providers that advertise identical embedding model names. */
export function embeddingProviderModelKey(provider: ProviderId, model: string): string {
  return JSON.stringify([provider, model]);
}

export interface EmbeddingCache {
  get(model: string, text: string): number[] | undefined;
  set(model: string, text: string, vector: number[]): void;
}

/**
 * Key is `hash(model | text)`. The gateway passes a provider-qualified model key; callers providing
 * or sharing a cache must use the same namespace. This is not a tenant or endpoint isolation boundary.
 */
export function embeddingCacheKey(model: string, text: string): string {
  return createHash('sha256').update(`${model}\u0000${text}`).digest('hex');
}

/** Embeddings are stable per model, so the default bounds are larger and longer-lived. */
const DEFAULT_MAX_ENTRIES = 5000;
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export class InMemoryEmbeddingCache implements EmbeddingCache {
  private readonly cache: TtlLruCache<number[]>;

  constructor(options: TtlLruCacheOptions = {}) {
    this.cache = new TtlLruCache<number[]>({
      maxEntries: options.maxEntries ?? DEFAULT_MAX_ENTRIES,
      ttlMs: options.ttlMs ?? DEFAULT_TTL_MS,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  }

  get(model: string, text: string): number[] | undefined {
    return this.cache.get(embeddingCacheKey(model, text));
  }

  set(model: string, text: string, vector: number[]): void {
    this.cache.set(embeddingCacheKey(model, text), vector);
  }

  get size(): number {
    return this.cache.size;
  }

  stats(): CacheStats {
    return this.cache.stats();
  }
}
