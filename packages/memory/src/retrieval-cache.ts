import { createHash } from 'node:crypto';

import type { KnowledgeItem, KnowledgeStatus } from './lifecycle.js';
import { buildRetrievalContext } from './retrieval.js';
import type { RetrievalContext, RetrievalRequest } from './retrieval.js';

/**
 * The corpus fingerprint (§2.7): any promotion, supersede, contradiction or maintenance pass changes
 * it, which changes the cache key and forces a miss. This is what keeps the cache safe against the
 * only failure that matters here — serving knowledge that was just contradicted.
 */
export function corpusFingerprint(corpus: readonly KnowledgeItem[]): string {
  let maxLastVerifiedAt: string | null = null;
  let maxRetrievalScore = 0;
  const statusCounts: Partial<Record<KnowledgeStatus, number>> = {};
  // Per-item digest. The aggregates above miss an edit that changes no count, no maximum and no
  // status — e.g. rewriting a statement, re-verifying an item older than the max, or a score change
  // that does not move the maximum. Folding each item's identity-bearing fields in makes any such edit
  // change the fingerprint, which is what keeps the cache from serving just-edited knowledge.
  const itemDigests: string[] = [];
  for (const item of corpus) {
    if (item.lastVerifiedAt !== null && (maxLastVerifiedAt === null || item.lastVerifiedAt > maxLastVerifiedAt)) {
      maxLastVerifiedAt = item.lastVerifiedAt;
    }
    maxRetrievalScore = Math.max(maxRetrievalScore, item.retrievalScore);
    statusCounts[item.status] = (statusCounts[item.status] ?? 0) + 1;
    itemDigests.push(
      `${item.id}|${item.status}|${item.lastVerifiedAt ?? ''}|${item.retrievalScore}|${item.contentHash}`,
    );
  }
  // Sorted so the fingerprint does not depend on corpus order; the values above are already order-independent.
  itemDigests.sort();
  return createHash('sha256')
    .update(
      JSON.stringify({
        itemCount: corpus.length,
        maxLastVerifiedAt,
        maxRetrievalScore,
        statusCounts,
        itemDigests,
      }),
    )
    .digest('hex');
}

export interface RetrievalCacheKeyInput {
  task: string;
  role: string;
  /** R62 — the project is part of the identity: a context built for one project is never served to another. */
  projectId?: string;
  stack?: string[];
  components?: string[];
  constraints?: string[];
}

export function retrievalCacheKey(input: RetrievalCacheKeyInput, fingerprint: string): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        task: input.task,
        role: input.role,
        projectId: input.projectId ?? null,
        stack: input.stack ?? [],
        components: input.components ?? [],
        constraints: input.constraints ?? [],
        corpusFingerprint: fingerprint,
      }),
    )
    .digest('hex');
}

export interface RetrievalCacheOptions {
  ttlMs?: number;
  now?: () => number;
}

export interface RetrievalCacheStats {
  size: number;
  hits: number;
  misses: number;
  clears: number;
}

const DEFAULT_TTL_MS = 15 * 60 * 1000;
const MAX_ENTRIES = 500;

/**
 * TTL cache keyed by `hash(task | role | projectId | stack | components | constraints |
 * corpusFingerprint)`. The fingerprint is the real invariant; the TTL is only a memory bound.
 */
export class RetrievalCache {
  private readonly store = new Map<string, { value: RetrievalContext; at: number }>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private hits = 0;
  private misses = 0;
  private clears = 0;

  constructor(options: RetrievalCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.now = options.now ?? ((): number => Date.now());
  }

  get(request: RetrievalRequest, corpus: readonly KnowledgeItem[]): RetrievalContext | undefined {
    const key = this.keyFor(request, corpus);
    const entry = this.store.get(key);
    if (entry === undefined || this.now() - entry.at >= this.ttlMs) {
      if (entry !== undefined) {
        this.store.delete(key);
      }
      this.misses += 1;
      return undefined;
    }
    // LRU, not FIFO: re-insert on a hit so the Map's insertion order tracks recency. Without this the
    // eviction loop in `set` would drop the oldest *inserted* entry even if it is the most-used, and
    // a hot key could be evicted while cold ones survive. The stored `at` is left unchanged, so the
    // TTL still counts from when the entry was built, not from the last hit.
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(request: RetrievalRequest, corpus: readonly KnowledgeItem[], context: RetrievalContext): void {
    this.store.set(this.keyFor(request, corpus), { value: context, at: this.now() });
    for (const oldest of this.store.keys()) {
      if (this.store.size <= MAX_ENTRIES) {
        break;
      }
      this.store.delete(oldest);
    }
  }

  /** Builds through the pure retrieval function and caches the result. */
  getOrBuild(request: RetrievalRequest, corpus: readonly KnowledgeItem[]): RetrievalContext {
    const cached = this.get(request, corpus);
    if (cached !== undefined) {
      return cached;
    }
    const context = buildRetrievalContext(request, corpus, this.now());
    this.set(request, corpus, context);
    return context;
  }

  clear(): void {
    this.store.clear();
    this.clears += 1;
  }

  get size(): number {
    return this.store.size;
  }

  stats(): RetrievalCacheStats {
    return { size: this.store.size, hits: this.hits, misses: this.misses, clears: this.clears };
  }

  private keyFor(request: RetrievalRequest, corpus: readonly KnowledgeItem[]): string {
    return retrievalCacheKey(
      {
        task: request.task,
        role: request.role ?? 'default',
        ...(request.projectId === undefined ? {} : { projectId: request.projectId }),
        ...(request.stack === undefined ? {} : { stack: request.stack }),
        ...(request.components === undefined ? {} : { components: request.components }),
        ...(request.constraints === undefined ? {} : { constraints: request.constraints }),
      },
      corpusFingerprint(corpus),
    );
  }
}
