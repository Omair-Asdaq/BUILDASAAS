import type { ModelTier } from '@buildasaas/shared-types';

import type { CompletionRequest, CompletionResult, RouteTarget } from './types.js';

/** High by default; tune up if any drift is observed (§2.10). */
export const DEFAULT_SIMILARITY_THRESHOLD = 0.97;

export interface SemanticCacheEntry {
  embedding: number[];
  embeddingSpace: string | null;
  result: CompletionResult;
  tier: ModelTier;
  /** The route that produced the entry. Part of the namespace, exactly as in the exact cache. */
  provider: string;
  model: string;
  system: string | null;
  maxTokens: number | null;
  /** Decoding parameters that change the reply's distribution, not just the prompt's meaning. */
  temperature: number | null;
  seed: number | null;
  reasoningEffort: NonNullable<CompletionRequest['reasoningEffort']> | null;
  promptVersion: string | null;
  cacheScope: string;
  /**
   * The requested output format, canonicalised to its JSON so two structurally equal formats compare
   * equal; `null` when the request did not opt in. Part of the namespace: a JSON-mode reply must
   * never be served to a plain request that happens to share the prompt (§2.3).
   */
  responseFormat: string | null;
}

export interface SemanticMatch {
  result: CompletionResult;
  similarity: number;
}

export interface SemanticCache {
  /** Implementations must include embeddingSpace in their namespace when it is supplied. */
  lookup(request: CompletionRequest, embedding: readonly number[], target: RouteTarget, embeddingSpace?: string): SemanticMatch | undefined;
  insert(
    request: CompletionRequest,
    embedding: readonly number[],
    target: RouteTarget,
    result: CompletionResult,
    embeddingSpace?: string,
  ): void;
  invalidate(predicate: (entry: SemanticCacheEntry) => boolean): number;
  clear(): void;
  readonly size: number;
}

export interface SemanticCacheOptions {
  threshold?: number;
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
}

const DEFAULT_MAX_ENTRIES = 1000;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Cosine similarity in [-1, 1]; 1 = identical direction. Returns `-1` — which can never clear a
 * positive threshold — when the vectors are not comparable (different dimensions, empty, or a
 * non-finite component). Silently comparing a prefix would let two different models' vectors
 * produce a false hit.
 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) {
    return -1;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (!Number.isFinite(av) || !Number.isFinite(bv)) {
      return -1;
    }
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  return denominator === 0 ? -1 : dot / denominator;
}

/**
 * The hard gates for a semantic hit (§2.3): explicit opt-in and deterministic decoding. With
 * sampling, a near-duplicate prompt is a different distribution and reuse would silently change
 * behaviour. The remaining gate — identical tier/system/maxTokens/promptVersion/scope — is
 * enforced by {@link InMemorySemanticCache.lookup}.
 */
export function semanticGatesPass(request: CompletionRequest): boolean {
  if (request.semanticEligible !== true) {
    return false;
  }
  return request.temperature === 0 || request.seed !== undefined;
}

interface TimedEntry extends SemanticCacheEntry {
  insertedAt: number;
  usedAt: number;
}

/**
 * Opt-in, hard-gated index of prior completions keyed by prompt embedding. A hit is **not** a
 * deterministic replay boundary (§2.5) — it must be treated as fresh-but-cheaper generation.
 *
 * Bounded by a TTL and by LRU eviction (a looked-up entry survives; the least recently used one is
 * dropped), so a hot entry is never evicted ahead of a cold one.
 */
export class InMemorySemanticCache implements SemanticCache {
  private entries: TimedEntry[] = [];
  private readonly threshold: number;
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: SemanticCacheOptions = {}) {
    this.threshold = options.threshold ?? DEFAULT_SIMILARITY_THRESHOLD;
    if (!Number.isFinite(this.threshold) || this.threshold <= 0 || this.threshold > 1) {
      throw new Error(`InMemorySemanticCache: threshold must be finite and greater than 0, at most 1 (got ${String(options.threshold)})`);
    }
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    if (!Number.isInteger(this.maxEntries) || this.maxEntries < 1) {
      throw new Error(`InMemorySemanticCache: maxEntries must be a positive integer (got ${String(options.maxEntries)})`);
    }
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    if (!Number.isFinite(this.ttlMs) || this.ttlMs <= 0) {
      throw new Error(`InMemorySemanticCache: ttlMs must be a positive number (got ${String(options.ttlMs)})`);
    }
    this.now = options.now ?? ((): number => Date.now());
  }

  lookup(
    request: CompletionRequest,
    embedding: readonly number[],
    target: RouteTarget,
    embeddingSpace?: string,
  ): SemanticMatch | undefined {
    if (!semanticGatesPass(request)) {
      return undefined;
    }
    this.purgeExpired();

    let best: TimedEntry | undefined;
    let bestScore = -1;
    for (const entry of this.entries) {
      if (entry.embeddingSpace !== (embeddingSpace ?? null) || !sameNamespace(entry, request, target)) {
        continue;
      }
      const score = cosineSimilarity(embedding, entry.embedding);
      if (score > bestScore) {
        bestScore = score;
        best = entry;
      }
    }
    if (best === undefined || bestScore < this.threshold) {
      return undefined;
    }
    best.usedAt = this.now();
    return { result: best.result, similarity: bestScore };
  }

  insert(
    request: CompletionRequest,
    embedding: readonly number[],
    target: RouteTarget,
    result: CompletionResult,
    embeddingSpace?: string,
  ): void {
    this.purgeExpired();
    const at = this.now();
    this.entries.push({
      embedding: [...embedding],
      embeddingSpace: embeddingSpace ?? null,
      result,
      tier: request.tier,
      provider: target.provider,
      model: target.model,
      system: request.system ?? null,
      maxTokens: request.maxTokens ?? null,
      temperature: request.temperature ?? null,
      seed: request.seed ?? null,
      reasoningEffort: request.reasoningEffort ?? null,
      promptVersion: request.promptVersion ?? null,
      cacheScope: request.cacheScope ?? 'global',
      responseFormat: responseFormatKey(request.responseFormat),
      insertedAt: at,
      usedAt: at,
    });
    while (this.entries.length > this.maxEntries) {
      this.evictLeastRecentlyUsed();
    }
  }

  invalidate(predicate: (entry: SemanticCacheEntry) => boolean): number {
    const kept = this.entries.filter((entry) => !predicate(entry));
    const removed = this.entries.length - kept.length;
    this.entries = kept;
    return removed;
  }

  clear(): void {
    this.entries = [];
  }

  get size(): number {
    return this.entries.length;
  }

  private purgeExpired(): void {
    const now = this.now();
    this.entries = this.entries.filter((entry) => now - entry.insertedAt < this.ttlMs);
  }

  private evictLeastRecentlyUsed(): void {
    let victim = 0;
    for (let i = 1; i < this.entries.length; i += 1) {
      const candidate = this.entries[i];
      const current = this.entries[victim];
      if (candidate !== undefined && current !== undefined && candidate.usedAt < current.usedAt) {
        victim = i;
      }
    }
    this.entries.splice(victim, 1);
  }
}

/**
 * The namespace a semantic hit may not cross: the request shape **and the answering route**. The
 * provider and model are part of it for the same reason they are part of the exact-cache key — two
 * families are not interchangeable, so a near-duplicate prompt must not serve one model's answer to
 * a request routed to another. (Phase 3b; the exact cache was scoped first.)
 */
function sameNamespace(entry: SemanticCacheEntry, request: CompletionRequest, target: RouteTarget): boolean {
  return (
    entry.tier === request.tier &&
    entry.provider === target.provider &&
    entry.model === target.model &&
    entry.system === (request.system ?? null) &&
    entry.maxTokens === (request.maxTokens ?? null) &&
    entry.temperature === (request.temperature ?? null) &&
    entry.seed === (request.seed ?? null) &&
    entry.reasoningEffort === (request.reasoningEffort ?? null) &&
    entry.promptVersion === (request.promptVersion ?? null) &&
    entry.cacheScope === (request.cacheScope ?? 'global') &&
    entry.responseFormat === responseFormatKey(request.responseFormat)
  );
}

/** Canonical, comparable form of an optional response format: JSON, or `null` when not opted in. */
function responseFormatKey(format: CompletionRequest['responseFormat']): string | null {
  return format === undefined ? null : JSON.stringify(format);
}
