import type { ModelTier } from '@buildasaas/shared-types';

import { AllProvidersFailedError, GatewayError } from './errors.js';
import { InMemoryCompletionCache, completionCacheKey } from './cache.js';
import type { CompletionCache } from './cache.js';
import { InMemoryEmbeddingCache } from './embedding-cache.js';
import type { EmbeddingCache } from './embedding-cache.js';
import { InMemoryCostLedger, cachedFromKind } from './ledger.js';
import type { CostLedger } from './ledger.js';
import { DEFAULT_PRICING, boundingPrice, computeCost, upperBoundCost } from './pricing.js';
import type { ModelPrice } from './pricing.js';
import type { BudgetCheck, ProviderCostBudget } from './budget.js';
import type { SemanticCache } from './semantic-cache.js';
import type {
  CompletionRequest,
  CompletionResult,
  ProviderAdapter,
  ProviderCompletionRequest,
  ProviderId,
  RouteTarget,
} from './types.js';

export type ProviderMap = Partial<Record<ProviderId, ProviderAdapter>>;

/** Minimal span surface so the gateway can annotate the caller's trace span (see `@buildasaas/observability`). */
export interface CacheSpan {
  setAttribute(key: string, value: unknown): void;
}

/** Span attribute names the gateway sets so the existing tracer shows cache behaviour. */
export const CACHE_ATTRIBUTES = {
  kind: 'cache.kind',
  hit: 'cache.hit',
  savedUsd: 'cache.saved_usd',
  similarity: 'cache.similarity',
} as const;

/** Completion-cache hit rate and savings, computed from the ledger (§2.2, §2.8). */
export interface GatewayCacheStats {
  hits: number;
  misses: number;
  rate: number;
  savedUsd: number;
  savedTokens: number;
}

/** Embedding-cache statistics, kept separate from the completion hit rate (§2.6). */
export interface GatewayEmbeddingCacheStats {
  hits: number;
  misses: number;
  rate: number;
  savedTokens: number;
}

export interface ModelGatewayConfig {
  providers: ProviderMap;
  /** Tier → ordered fallback chain (first healthy provider wins). */
  routes: Partial<Record<ModelTier, RouteTarget[]>>;
  cache?: CompletionCache;
  /** Semantic (prompt-similarity) cache; **off unless provided** (§2.3, §2.10). */
  semanticCache?: SemanticCache;
  embeddingCache?: EmbeddingCache;
  ledger?: CostLedger;
  budget?: BudgetCheck;
  /**
   * A USD ceiling **per provider** (Phase 3b). Off unless provided. When set, a provider whose cost
   * cannot be bounded — one with no pricing entry at all — is refused rather than called unpriced.
   */
  providerCaps?: ProviderCostBudget;
  pricing?: readonly ModelPrice[];
  /** Provider preference order for embeddings. Defaults to the configured providers. */
  embedOrder?: ProviderId[];
  now?: () => number;
  /** Optional trace span the gateway annotates with `cache.*` attributes. */
  span?: CacheSpan;
}

export interface ModelGateway {
  complete(request: CompletionRequest): Promise<CompletionResult>;
  embed(text: string): Promise<number[]>;
  stream(request: CompletionRequest): AsyncIterable<string>;
  cacheStats(): GatewayCacheStats;
  embeddingCacheStats(): GatewayEmbeddingCacheStats;
}

const MAX_TOKENS_PER_CALL = 1_000_000;

/** Rough token estimate used for the pre-call budget reservation. */
export function estimateTokens(request: CompletionRequest): number {
  const requested = request.maxTokens ?? 1024;
  if (!Number.isFinite(requested) || requested < 0) {
    throw new GatewayError(`invalid maxTokens: ${String(requested)}`);
  }
  const promptTokens = Math.ceil(request.prompt.length / 4);
  return Math.max(1, Math.min(MAX_TOKENS_PER_CALL, promptTokens + requested));
}

export class DefaultModelGateway implements ModelGateway {
  private readonly providers: ProviderMap;
  private readonly routes: Partial<Record<ModelTier, RouteTarget[]>>;
  private readonly cache: CompletionCache;
  private readonly semanticCache: SemanticCache | undefined;
  private readonly embeddingCache: EmbeddingCache;
  private readonly ledger: CostLedger;
  private readonly budget: BudgetCheck | undefined;
  private readonly providerCaps: ProviderCostBudget | undefined;
  private readonly pricing: readonly ModelPrice[];
  private readonly embedOrder: ProviderId[];
  private readonly now: () => number;
  private readonly span: CacheSpan | undefined;
  private embeddingSavedTokens = 0;
  private embeddingHits = 0;
  private embeddingMisses = 0;

  constructor(config: ModelGatewayConfig) {
    this.providers = config.providers;
    this.routes = config.routes;
    this.cache = config.cache ?? new InMemoryCompletionCache();
    this.semanticCache = config.semanticCache;
    this.embeddingCache = config.embeddingCache ?? new InMemoryEmbeddingCache();
    this.ledger = config.ledger ?? new InMemoryCostLedger();
    this.budget = config.budget;
    this.providerCaps = config.providerCaps;
    this.pricing = config.pricing ?? DEFAULT_PRICING;
    this.embedOrder = config.embedOrder ?? (Object.keys(config.providers) as ProviderId[]);
    this.now = config.now ?? ((): number => Date.now());
    this.span = config.span;
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    // The route is resolved first: the provider and the model are part of the completion identity, so
    // a key computed without them could serve one model's completion to a request routed to another.
    const targets = this.routes[request.tier];
    if (targets === undefined || targets.length === 0) {
      throw new GatewayError(`no route configured for tier ${request.tier}`);
    }
    const primary = targets[0];
    if (primary === undefined) {
      throw new GatewayError(`no route configured for tier ${request.tier}`);
    }

    const key = completionCacheKey(request, primary);
    const hit = this.cache.get(key);
    if (hit !== undefined) {
      const result: CompletionResult = {
        ...hit,
        cached: true,
        cacheKind: 'exact',
        similarity: null,
        costUsd: 0,
      };
      this.recordHit(request, result, hit.costUsd, hit.tokensIn, hit.tokensOut);
      return result;
    }

    let embedding: number[] | undefined;
    if (this.semanticCache !== undefined && request.semanticEligible === true) {
      embedding = await this.tryEmbed(request.prompt);
      if (embedding !== undefined) {
        // Scoped to the route that would answer this request: a near-duplicate prompt must not serve
        // one model's completion to a request routed to another (Phase 3b).
        const match = this.semanticCache.lookup(request, embedding, primary);
        if (match !== undefined) {
          const result: CompletionResult = {
            ...match.result,
            cached: true,
            cacheKind: 'semantic',
            similarity: match.similarity,
            costUsd: 0,
          };
          this.recordHit(request, result, match.result.costUsd, match.result.tokensIn, match.result.tokensOut);
          return result;
        }
      }
    }

    // Reserve budget only for calls that will actually hit a provider.
    this.budget?.reserve(estimateTokens(request));

    const attempts: { provider: string; reason: string }[] = [];

    for (const target of targets) {
      const adapter = this.providers[target.provider];
      if (adapter === undefined) {
        attempts.push({ provider: target.provider, reason: 'adapter not configured' });
        continue;
      }

      // The reservation is an upper bound taken before the call, so this provider's cap can only be
      // crossed by rounding. A provider whose cost cannot be bounded at all is refused rather than
      // called unpriced — an unbounded call is the runaway the cap exists to stop (Phase 3b).
      let reservation: number | undefined;
      const started = this.now();
      try {
        reservation = this.reserveProviderCost(request, target);
        const response = await adapter.complete(this.toProviderRequest(request, target.model));
        const latencyMs = this.now() - started;
        const costUsd = computeCost(
          this.pricing,
          target.provider,
          target.model,
          response.tokensIn,
          response.tokensOut,
        );

        this.budget?.reconcile(response.tokensIn + response.tokensOut);
        this.reconcileProviderCost(target, reservation, costUsd);
        this.ledger.record({
          provider: target.provider,
          model: target.model,
          tokensIn: response.tokensIn,
          tokensOut: response.tokensOut,
          cached: cachedFromKind('none'),
          cacheKind: 'none',
          savedUsd: 0,
          savedTokensIn: 0,
          savedTokensOut: 0,
          latencyMs,
          costUsd,
          promptVersion: request.promptVersion ?? null,
        });

        const result: CompletionResult = {
          text: response.text,
          provider: target.provider,
          model: target.model,
          tokensIn: response.tokensIn,
          tokensOut: response.tokensOut,
          cached: cachedFromKind('none'),
          cacheKind: 'none',
          similarity: null,
          costUsd,
          latencyMs,
        };
        // Stored under the key of the target that answered, so a fallback's completion is never
        // served to a request whose primary route is a different model.
        this.cache.set(completionCacheKey(request, target), result);
        if (embedding !== undefined) {
          this.semanticCache?.insert(request, embedding, target, result);
        }
        this.annotate('none', false, 0, null);
        return result;
      } catch (error) {
        // The attempt did not reach the provider (the adapter throws on failure), so its reservation
        // is returned rather than left to consume a later call's headroom.
        if (reservation !== undefined) {
          this.providerCaps?.release(target.provider, reservation);
        }
        attempts.push({
          provider: target.provider,
          reason: error instanceof Error ? error.message : 'unknown error',
        });
      }
    }

    throw new AllProvidersFailedError(attempts);
  }

  async embed(text: string): Promise<number[]> {
    const attempts: { provider: string; reason: string }[] = [];
    // A hit/miss is counted once per logical call, not once per provider attempted (H2).
    let counted = false;
    const count = (kind: 'hit' | 'miss'): void => {
      if (counted) {
        return;
      }
      counted = true;
      if (kind === 'hit') {
        this.embeddingHits += 1;
      } else {
        this.embeddingMisses += 1;
      }
    };

    for (const provider of this.embedOrder) {
      const adapter = this.providers[provider];
      if (adapter === undefined) {
        continue;
      }
      const model = adapter.embedModel ?? provider;
      const cached = this.embeddingCache.get(model, text);
      if (cached !== undefined) {
        count('hit');
        this.embeddingSavedTokens += estimateTokens({ tier: 'S', prompt: text, maxTokens: 0 });
        return cached;
      }
      try {
        const vector = await adapter.embed(text);
        this.embeddingCache.set(model, text, vector);
        count('miss');
        return vector;
      } catch (error) {
        attempts.push({
          provider,
          reason: error instanceof Error ? error.message : 'unknown error',
        });
      }
    }
    throw new AllProvidersFailedError(attempts);
  }

  async *stream(request: CompletionRequest): AsyncIterable<string> {
    // Phase 0.2: single-chunk stream. True token streaming (SSE) is a follow-up.
    const result = await this.complete(request);
    yield result.text;
  }

  cacheStats(): GatewayCacheStats {
    return {
      hits: this.ledger.hits(),
      misses: this.ledger.misses(),
      rate: this.ledger.hitRate(),
      savedUsd: this.ledger.savedUsd(),
      savedTokens: this.ledger.savedTokens(),
    };
  }

  embeddingCacheStats(): GatewayEmbeddingCacheStats {
    const total = this.embeddingHits + this.embeddingMisses;
    return {
      hits: this.embeddingHits,
      misses: this.embeddingMisses,
      rate: total === 0 ? 0 : this.embeddingHits / total,
      savedTokens: this.embeddingSavedTokens,
    };
  }

  /**
   * Reserves a provider's upper-bound cost, or `undefined` when no cap is configured. The bound uses
   * the model's own price when it has one and the provider's most expensive known rate otherwise, so
   * an unknown model cannot slip past the cap at a computed cost of zero. A provider with no pricing
   * entry at all cannot be bounded, so it is refused rather than called unpriced.
   */
  private reserveProviderCost(request: CompletionRequest, target: RouteTarget): number | undefined {
    const caps = this.providerCaps;
    if (caps === undefined) {
      return undefined;
    }
    const price = boundingPrice(this.pricing, target.provider, target.model);
    if (price === undefined) {
      throw new GatewayError(
        `no pricing for provider '${target.provider}': a configured cost cap cannot bound an unpriced provider`,
      );
    }
    const estimate = upperBoundCost(price, estimateTokens(request));
    caps.reserve(target.provider, estimate);
    return estimate;
  }

  /** Replaces a reservation with what the provider actually charged. */
  private reconcileProviderCost(target: RouteTarget, reservation: number | undefined, costUsd: number): void {
    if (reservation === undefined) {
      return;
    }
    this.providerCaps?.release(target.provider, reservation);
    this.providerCaps?.reconcile(target.provider, costUsd);
  }

  private recordHit(
    request: CompletionRequest,
    result: CompletionResult,
    savedUsd: number,
    savedTokensIn: number,
    savedTokensOut: number,
  ): void {
    this.ledger.record({
      provider: result.provider,
      model: result.model,
      tokensIn: 0,
      tokensOut: 0,
      cached: cachedFromKind(result.cacheKind),
      cacheKind: result.cacheKind,
      savedUsd,
      savedTokensIn,
      savedTokensOut,
      latencyMs: 0,
      costUsd: 0,
      promptVersion: request.promptVersion ?? null,
    });
    this.annotate(result.cacheKind, true, savedUsd, result.similarity);
  }

  private annotate(
    kind: CompletionResult['cacheKind'],
    hit: boolean,
    savedUsd: number,
    similarity: number | null,
  ): void {
    if (this.span === undefined) {
      return;
    }
    this.span.setAttribute(CACHE_ATTRIBUTES.kind, kind);
    this.span.setAttribute(CACHE_ATTRIBUTES.hit, hit);
    this.span.setAttribute(CACHE_ATTRIBUTES.savedUsd, savedUsd);
    if (similarity !== null) {
      this.span.setAttribute(CACHE_ATTRIBUTES.similarity, similarity);
    }
  }

  /** Semantic lookup embeds the prompt; a failure to embed simply skips the semantic cache. */
  private async tryEmbed(text: string): Promise<number[] | undefined> {
    try {
      return await this.embed(text);
    } catch {
      return undefined;
    }
  }

  private toProviderRequest(request: CompletionRequest, model: string): ProviderCompletionRequest {
    return {
      model,
      prompt: request.prompt,
      ...(request.system !== undefined ? { system: request.system } : {}),
      ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.seed !== undefined ? { seed: request.seed } : {}),
    };
  }
}
