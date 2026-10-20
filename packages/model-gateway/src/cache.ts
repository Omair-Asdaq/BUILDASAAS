import type { CompletionRequest, CompletionResult, RouteTarget } from './types.js';

/** How a completion was produced: a provider call, an exact hit, or a semantic hit. */
export type CacheKind = 'none' | 'exact' | 'semantic';

export interface CompletionCache {
  get(key: string): CompletionResult | undefined;
  set(key: string, value: CompletionResult): void;
  stats(): CacheStats;
}

export interface TtlLruCacheOptions {
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
}

export interface CacheStats {
  size: number;
  hits: number;
  misses: number;
  evictions: number;
  expirations: number;
}

/** Default exact-cache bounds: bounded memory, no correctness impact (`promptVersion` is the key). */
const DEFAULT_MAX_ENTRIES = 1000;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Bounded cache with both a TTL and an LRU eviction policy. Expired entries are a miss and are
 * evicted on read; the least-recently-used entry is dropped when the size cap is exceeded.
 */
export class TtlLruCache<V> {
  private readonly store = new Map<string, { value: V; at: number }>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private expirations = 0;

  constructor(options: TtlLruCacheOptions = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    if (!Number.isInteger(this.maxEntries) || this.maxEntries < 1) {
      // A zero-sized cache silently drops everything written to it — that is a misconfiguration,
      // not a request to cache nothing.
      throw new Error(`TtlLruCache: maxEntries must be a positive integer (got ${String(options.maxEntries)})`);
    }
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    if (!Number.isFinite(this.ttlMs) || this.ttlMs <= 0) {
      throw new Error(`TtlLruCache: ttlMs must be a positive number (got ${String(options.ttlMs)})`);
    }
    this.now = options.now ?? ((): number => Date.now());
  }

  get(key: string): V | undefined {
    const entry = this.store.get(key);
    if (entry === undefined) {
      this.misses += 1;
      return undefined;
    }
    if (this.now() - entry.at >= this.ttlMs) {
      this.store.delete(key);
      this.expirations += 1;
      this.misses += 1;
      return undefined;
    }
    // LRU touch: move the entry to the most-recently-used position.
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key: string, value: V): void {
    this.store.delete(key);
    this.store.set(key, { value, at: this.now() });
    for (const oldest of this.store.keys()) {
      if (this.store.size <= this.maxEntries) {
        break;
      }
      this.store.delete(oldest);
      this.evictions += 1;
    }
  }

  invalidate(predicate: (key: string) => boolean): number {
    let removed = 0;
    for (const key of [...this.store.keys()]) {
      if (predicate(key)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }

  stats(): CacheStats {
    return {
      size: this.store.size,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      expirations: this.expirations,
    };
  }
}

/**
 * The request-scoped part of a completion-cache key: the prompt, the system prompt, decoding
 * parameters, the prompt version, and the cache scope. A cache hit is also the determinism boundary
 * for replay (recorded as `cached: true`). A hit may never cross scopes (§2.4) — two projects must
 * not receive each other's completions.
 *
 * This is **not** the whole identity. A completion identity is
 * {@link completionCacheKey}(request, target): two providers, or two models behind one provider, are
 * not interchangeable, so a key without the answering target lets one family's completion be served
 * to a request routed to another.
 */
export function cacheKey(request: CompletionRequest): string {
  return JSON.stringify({
    tier: request.tier,
    prompt: request.prompt,
    system: request.system ?? null,
    maxTokens: request.maxTokens ?? null,
    // The requested output format is part of the identity: rewriting the same prompt into JSON mode is
    // a different reply, and serving the old one would be a stale hit, not a saving.
    responseFormat: request.responseFormat ?? null,
    temperature: request.temperature ?? null,
    seed: request.seed ?? null,
    promptVersion: request.promptVersion ?? null,
    // A bounded reasoning budget is a different reply. Only present when asked for, so every key made
    // before the option existed is unchanged.
    ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
    // One convention across both caches: an absent scope *is* `'global'`, matching the semantic
    // cache, so an explicit `'global'` and an unnamed scope share a key instead of forking it.
    cacheScope: request.cacheScope ?? 'global',
  });
}

/**
 * The completion-cache identity: **the request and the route target that answers it**. The provider
 * and the model are part of the key, so changing the route — or answering from a fallback — changes
 * the key rather than silently reusing another model's completion (Phase 3b).
 */
export function completionCacheKey(request: CompletionRequest, target: RouteTarget): string {
  return `${target.provider}|${target.model}|${cacheKey(targetedRequest(request, target))}`;
}

/**
 * The request as a target sends it: with the target's reasoning effort when the request names none. One
 * definition for the wire and both caches, so a reply is never keyed on an effort it was not asked at.
 */
export function targetedRequest(request: CompletionRequest, target: RouteTarget): CompletionRequest {
  return request.reasoningEffort === undefined && target.reasoningEffort !== undefined
    ? { ...request, reasoningEffort: target.reasoningEffort }
    : request;
}

/** Thin wrapper over {@link TtlLruCache} so existing call sites keep working unchanged. */
export class InMemoryCompletionCache implements CompletionCache {
  private readonly cache: TtlLruCache<CompletionResult>;

  constructor(options: TtlLruCacheOptions = {}) {
    this.cache = new TtlLruCache<CompletionResult>(options);
  }

  get(key: string): CompletionResult | undefined {
    return this.cache.get(key);
  }

  set(key: string, value: CompletionResult): void {
    this.cache.set(key, value);
  }

  get size(): number {
    return this.cache.size;
  }

  stats(): CacheStats {
    return this.cache.stats();
  }
}
