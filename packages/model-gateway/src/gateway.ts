import type { ModelTier } from '@buildasaas/shared-types';

import {
  AllProvidersFailedError,
  GatewayError,
  ProviderError,
  ReservationHoldError,
} from './errors.js';
import type { ProviderUsage } from './errors.js';
import { InMemoryCompletionCache, completionCacheKey } from './cache.js';
import type { CompletionCache } from './cache.js';
import { embeddingProviderModelKey, InMemoryEmbeddingCache } from './embedding-cache.js';
import type { EmbeddingCache } from './embedding-cache.js';
import { InMemoryCostLedger, cachedFromKind } from './ledger.js';
import type { CostLedger } from './ledger.js';
import { DEFAULT_PRICING, boundingPrice, computeCost, upperBoundCost } from './pricing.js';
import type { ModelPrice } from './pricing.js';
import type { BudgetCheck, ProviderCostBudget } from './budget.js';
import { describeReservationStoreFailure } from './reservations.js';
import type { ReservationStore } from './reservations.js';
import type { SemanticCache } from './semantic-cache.js';
import { describeUnknownUsageSinkFailure } from './unknown-usage.js';
import type { UnknownUsageReason, UnknownUsageSink } from './unknown-usage.js';
import { routeKey } from './types.js';
import type {
  ProviderCompletionResponse,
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
  savedUsdKnown: 'cache.saved_usd_known',
  similarity: 'cache.similarity',
} as const;

/** Completion-cache hit rate and savings, computed from the ledger (§2.2, §2.8). */
export interface GatewayCacheStats {
  hits: number;
  misses: number;
  rate: number;
  savedUsd: number | null;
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
  /**
   * A durable destination for unknown-usage records, **off unless provided**. Absent — every existing
   * construction — leaves behaviour exactly as it was: the unknown attempt is held in the ledger and
   * warned about. The sink records the attempt; it does not make the reservation durable, and a sink
   * failure is a warning that cannot change the call's outcome.
   */
  unknownUsageSink?: UnknownUsageSink;
  budget?: BudgetCheck;
  /**
   * A USD ceiling **per route** (`provider|model`, Phase L1). Off unless provided. When set, a route
   * whose cost cannot be estimated — one with no exact model pricing entry — is refused rather than called
   * unpriced.
   */
  providerCaps?: ProviderCostBudget;
  /**
   * A durable store for the reservation taken before each provider attempt, **off unless provided**.
   * Absent — every existing construction — leaves behaviour exactly as it was: the token and per-route
   * cost holds live in this process and a restart forgets them. With a store, a hold is written before
   * the adapter is called and settled or released when the outcome is known; an unknown outcome leaves
   * it open. It is a reservation, not an invoice: nothing here establishes what a provider bills.
   */
  reservations?: ReservationStore;
  pricing?: readonly ModelPrice[];
  /**
   * The `max_tokens` a request gets when it names none. The default of 1024 is too small for a
   * reasoning model: the whole budget goes to reasoning, `content` comes back empty, and a caller
   * reading `text` sees an empty answer rather than a truncated one. A caller driving such a model
   * raises this instead of setting `maxTokens` on every request.
   */
  defaultMaxTokens?: number;
  /** Provider preference order for embeddings. Defaults to the configured providers. */
  embedOrder?: ProviderId[];
  /** 429/5xx retry policy. Defaults to {@link DEFAULT_RETRY_POLICY}. */
  retry?: RetryPolicy;
  /** Injectable sleep so a test can exercise backoff without waiting. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Optional trace span the gateway annotates with `cache.*` attributes. */
  span?: CacheSpan;
}

/** Bounded retry for a target that answered 429 or 5xx. */
export interface RetryPolicy {
  /** Total attempts per target, including the first. 1 disables retrying. */
  maxAttempts: number;
  /** Base delay for exponential backoff: the nth retry waits `baseDelayMs * 2 ** (n - 1)`. */
  baseDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = { maxAttempts: 3, baseDelayMs: 250 };

function canStream(
  adapter: ProviderAdapter,
): adapter is ProviderAdapter & { stream: NonNullable<ProviderAdapter['stream']> } {
  return adapter.stream !== undefined;
}

/**
 * A connection that dropped before any response arrived: Node's `fetch` rejects with
 * `TypeError('fetch failed')`. Measured in one live pass (L26, 2026-10-17): 3 of 5 runs ended on it after
 * 61 to 124 s, while calls of up to 201 s around them answered. A timeout is a different error (a
 * `TimeoutError`) and is not this: it has already waited the whole ceiling.
 */
export function isDroppedConnection(error: unknown): boolean {
  return error instanceof TypeError && error.message === 'fetch failed';
}

/**
 * A 429, a 5xx or a dropped connection is worth another attempt — the provider is briefly unable or
 * unreachable, not wrong. A malformed body, a timeout and every other status are **failed steps**:
 * retrying them would only spend twice.
 */
function isRetryable(error: unknown): boolean {
  if (isDroppedConnection(error)) {
    return true;
  }
  return (
    error instanceof ProviderError &&
    !error.malformed &&
    (error.status === 429 || error.status >= 500)
  );
}

/**
 * Why an invoked attempt's usage is unknown, from the error that ended it.
 *
 * A caller abort is named first: the provider's behaviour is unknown because nobody was waiting for it
 * any more, not because it failed. A `malformed` provider error means the provider answered and its
 * body carried no usable usage. Anything else failed with no answer read, so it may still have been
 * processed.
 */
function unknownReasonOf(error: unknown, request: CompletionRequest): UnknownUsageReason {
  if (request.signal?.aborted === true) {
    return 'caller-aborted';
  }
  if (error instanceof ProviderError && error.malformed) {
    return 'usage-not-reported';
  }
  return 'attempt-failed';
}

/** A call's worst-case cost against what its route may still spend. */
export interface CallHeadroom {
  /** The estimated cost the gateway reserves for the call before it is made. */
  worstCaseUsd: number;
  remainingUsd: number;
}

/**
 * The error a caller-supplied abort produces: the standard `AbortError` shape, carrying the signal's own
 * reason when it has one. It is deliberately **not** a `ProviderError`: the provider did not answer, and
 * a run that aborted mid-call has no evidence about what the provider did — only that it was asked to
 * stop. Retrying or falling through to another provider on it would spend for a call nobody wants.
 */
export function callerAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  const error = new Error('the caller aborted the model call');
  error.name = 'AbortError';
  return error;
}

/** Refuses a call whose caller abort has already fired; a no-op otherwise. */
function assertNotAborted(request: CompletionRequest): void {
  if (request.signal?.aborted === true) {
    throw callerAbortError(request.signal);
  }
}

export interface ModelGateway {
  complete(request: CompletionRequest): Promise<CompletionResult>;
  embed(text: string): Promise<number[]>;
  stream(request: CompletionRequest): AsyncIterable<string>;
  cacheStats(): GatewayCacheStats;
  embeddingCacheStats(): GatewayEmbeddingCacheStats;
  /**
   * The call's worst case against its primary route's remaining cost cap, computed as the reservation
   * is; `undefined` when the route has no cap. A caller asks before a call it can do without, rather than
   * learning of the cap from a refusal.
   */
  headroom?(request: CompletionRequest): CallHeadroom | undefined;
}

const MAX_TOKENS_PER_CALL = 1_000_000;

/**
 * Heuristic prompt-token count for the pre-call reservation. ASCII is estimated at four characters
 * per token and other code points at one each. Actual tokenization and provider
 * framing can differ, so this is not a hard upper bound on a provider's eventual usage.
 */
function estimatePromptTokens(prompt: string): number {
  let ascii = 0;
  let nonAscii = 0;
  for (const char of prompt) {
    if ((char.codePointAt(0) ?? 0) < 0x80) {
      ascii += 1;
    } else {
      nonAscii += 1;
    }
  }
  return Math.ceil(ascii / 4) + nonAscii;
}

/** Rough token estimate used for the pre-call budget reservation. */
export function estimateTokens(request: CompletionRequest): number {
  const requested = request.maxTokens ?? 1024;
  if (!Number.isFinite(requested) || requested < 0) {
    throw new GatewayError(`invalid maxTokens: ${String(requested)}`);
  }
  const promptTokens = estimatePromptTokens(request.prompt) + estimatePromptTokens(request.system ?? '');
  // Only output is capped when the request is sent. Preserve the full prompt estimate in addition.
  return Math.max(1, promptTokens + Math.min(MAX_TOKENS_PER_CALL, requested));
}

export class DefaultModelGateway implements ModelGateway {
  private readonly providers: ProviderMap;
  private readonly routes: Partial<Record<ModelTier, RouteTarget[]>>;
  private readonly cache: CompletionCache;
  private readonly semanticCache: SemanticCache | undefined;
  private readonly embeddingCache: EmbeddingCache;
  private readonly ledger: CostLedger;
  private readonly unknownUsageSink: UnknownUsageSink | undefined;
  private readonly budget: BudgetCheck | undefined;
  private readonly providerCaps: ProviderCostBudget | undefined;
  private readonly reservations: ReservationStore | undefined;
  private readonly pricing: readonly ModelPrice[];
  private readonly defaultMaxTokens: number;
  private readonly embedOrder: ProviderId[];
  private readonly retry: RetryPolicy;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly span: CacheSpan | undefined;
  private embeddingSavedTokens = 0;
  private embeddingHits = 0;
  /** Ledger/cache writes that failed without changing the provider outcome. */
  private bookkeepingFailures = 0;
  /** Unknown-usage sink writes that failed without changing the provider outcome. */
  private unknownUsageSinkFailures = 0;
  /** Durable hold writes (settle/release) that failed without changing the provider outcome. */
  private reservationStoreFailures = 0;
  private embeddingMisses = 0;

  constructor(config: ModelGatewayConfig) {
    this.providers = config.providers;
    this.routes = config.routes;
    this.cache = config.cache ?? new InMemoryCompletionCache();
    this.semanticCache = config.semanticCache;
    this.embeddingCache = config.embeddingCache ?? new InMemoryEmbeddingCache();
    this.ledger = config.ledger ?? new InMemoryCostLedger();
    this.unknownUsageSink = config.unknownUsageSink;
    this.budget = config.budget;
    this.providerCaps = config.providerCaps;
    this.reservations = config.reservations;
    this.pricing = config.pricing ?? DEFAULT_PRICING;
    const defaultMaxTokens = config.defaultMaxTokens ?? 1024;
    if (!Number.isInteger(defaultMaxTokens) || defaultMaxTokens < 1) {
      throw new GatewayError(
        `defaultMaxTokens must be an integer >= 1 (got ${String(defaultMaxTokens)})`,
      );
    }
    this.defaultMaxTokens = defaultMaxTokens;
    this.embedOrder = config.embedOrder ?? (Object.keys(config.providers) as ProviderId[]);
    const retry = config.retry ?? DEFAULT_RETRY_POLICY;
    if (!Number.isInteger(retry.maxAttempts) || retry.maxAttempts < 1) {
      throw new GatewayError(
        `retry.maxAttempts must be an integer >= 1 (got ${String(retry.maxAttempts)})`,
      );
    }
    if (!Number.isFinite(retry.baseDelayMs) || retry.baseDelayMs < 0) {
      throw new GatewayError(
        `retry.baseDelayMs must be non-negative (got ${String(retry.baseDelayMs)})`,
      );
    }
    this.retry = retry;
    this.sleep =
      config.sleep ?? ((ms): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = config.now ?? ((): number => Date.now());
    this.span = config.span;
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    // An abort that has already fired is checked before any cache read: the caller asked the call to
    // stop, and serving it from a cache would report work that nobody is waiting for any more.
    assertNotAborted(request);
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

    const hit = this.exactCacheHit(request, primary);
    if (hit !== undefined) {
      return hit;
    }

    let embedding: { vector: number[]; space: string } | undefined;
    if (this.semanticCache !== undefined && request.semanticEligible === true) {
      if (request.beforeProviderAttempt !== undefined) {
        throw new GatewayError('guarded completions cannot use semantic caching: embedding attempts are not guarded');
      }
      embedding = await this.tryEmbed(request.prompt);
      if (embedding !== undefined) {
        // Scoped to the route that would answer this request: a near-duplicate prompt must not serve
        // one model's completion to a request routed to another (Phase 3b).
        const match = this.semanticCache.lookup(request, embedding.vector, primary, embedding.space);
        if (match !== undefined) {
          const result: CompletionResult = {
            ...match.result,
            cached: true,
            cacheKind: 'semantic',
            similarity: match.similarity,
            costUsd: 0,
            // A hit never called a provider, so it has no provider latency; the ledger records 0 and
            // the result must agree rather than carry the original call's latency.
            latencyMs: 0,
          };
          this.recordHit(
            request,
            result,
            match.result.costUsd,
            match.result.tokensIn,
            match.result.tokensOut,
          );
          return result;
        }
      }
    }

    // Reserve budget only for calls that will actually hit a provider. The reservation is taken per
    // attempt inside `callTarget`, so a retry's own tokens are bounded as well.
    const attempts: { provider: string; reason: string }[] = [];

    for (const target of targets) {
      // Between targets as well: an abort that fired while the previous provider was tried must not
      // spend on this one. The fallback chain is for a provider that could not answer, not for a
      // caller who stopped waiting.
      assertNotAborted(request);
      const adapter = this.providers[target.provider];
      if (adapter === undefined) {
        attempts.push({ provider: target.provider, reason: 'adapter not configured' });
        continue;
      }

      // A prior fallback may have stored this exact request under *its* target's key. The read is per
      // target — symmetric with the write — so a fallback's completion is reused on the next call that
      // falls through to the same target, instead of being stored where nothing ever looks.
      // The primary was already checked before the loop, so it is looked up again only when the call
      // awaited an embedding since then: a concurrent identical request may have stored it meanwhile.
      if (target !== primary || embedding !== undefined) {
        const targetHit = this.exactCacheHit(request, target);
        if (targetHit !== undefined) {
          return targetHit;
        }
      }

      // The reservation is taken per *attempt* inside `callTarget` (not once per target), so a
      // retry's own tokens are bounded too. `estimateTokens` uses the defaulted request, so the
      // reservation uses the same requested output limit as the call: with a large `defaultMaxTokens`
      // the raw request would otherwise reserve `maxTokens ?? 1024` while sending a larger limit.
      const estimate = estimateTokens(this.withDefaultMaxTokens(request));

      const outcome = await this.callTarget(request, target, adapter, estimate, embedding);
      if (outcome.ok) {
        return outcome.result;
      }
      attempts.push({ provider: target.provider, reason: outcome.reason });
    }

    throw new AllProvidersFailedError(attempts);
  }

  /**
   * One target, retried up to `retry.maxAttempts` on a 429 or 5xx with exponential backoff. Every
   * attempt settles its own reservation: a success is charged at its reported cost, a failure that
   * reports usage is charged for those tokens, and a failure before invoking the adapter returns its
   * reservation. When usage is unknown after invocation, the reservation remains held in this process.
   * A malformed body is never retried — it is a failed step, not a flake.
   *
   * With a durable store, each attempt also opens a hold **before** the adapter is called and settles
   * it once the outcome is known. An unknown outcome leaves that attempt's hold open by design, so a
   * retried attempt that reported no usage keeps its own open hold.
   */
  private async callTarget(
    request: CompletionRequest,
    target: RouteTarget,
    adapter: ProviderAdapter,
    estimate: number,
    embedding: { vector: number[]; space: string } | undefined,
  ): Promise<{ ok: true; result: CompletionResult } | { ok: false; reason: string }> {
    const route = routeKey(target.provider, target.model);
    let reason = 'unknown error';

    for (let attempt = 1; attempt <= this.retry.maxAttempts; attempt += 1) {
      // A caller abort is not a provider fault, so it is never retried: it ends the call here, before
      // the guard, the reservation or the adapter.
      assertNotAborted(request);
      // Run outside provider-error handling: a refusal must abort the whole request, not retry or fall back.
      await request.beforeProviderAttempt?.(target);
      assertNotAborted(request);
      const started = this.now();
      // Reserved per attempt, so a retry cannot run beside an abandoned reservation. A hard token
      // ceiling throws `BudgetExceededError` here, which aborts the whole call rather than falling
      // through to the next provider.
      this.budget?.reserve(estimate);
      let reservation: number | undefined;
      let providerInvoked = false;
      let holdId: string | undefined;
      // True only when the durable hold could not be written: not a provider outcome at all.
      let holdFailure = false;
      let response: ProviderCompletionResponse;
      let latencyMs: number;
      try {
        // Reserve against configured prices before invoking the adapter. This is an estimate rather
        // than a guarantee of the provider's final usage or bill. An unpriced provider is refused.
        const effective = this.withDefaultMaxTokens(request);
        reservation = this.reserveProviderCost(effective, target);
        // The hold is durable *before* the attempt: after this a restart knows what this process was
        // about to spend, instead of restoring headroom that may already have been used.
        try {
          holdId = await this.openHold(effective, target, estimate, reservation);
        } catch (error) {
          holdFailure = true;
          throw error;
        }
        // A cancellation may have arrived while the durable hold was being written. The provider
        // has not been called yet, so the catch path can safely release the hold and local budgets.
        assertNotAborted(request);
        providerInvoked = true;
        response = await adapter.complete(this.toProviderRequest(effective, target));
        latencyMs = this.now() - started;
      } catch (error) {
        const failedLatencyMs = this.now() - started;
        if (holdFailure) {
          // The provider was never called, so the local reservations go back and the whole call ends
          // here: a fallback would reach a provider with the same broken store and no durable hold.
          this.budget?.release(estimate);
          if (reservation !== undefined) {
            this.providerCaps?.release(route, reservation);
          }
          throw error;
        }
        const reported = error instanceof ProviderError ? error.usage : null;
        if (reported !== null) {
          // The provider answered, so it charged for those tokens even though the call failed.
          // Releasing the reservation without reconciling would have made the retry free (L0 gap (e)).
          this.budget?.reconcile(estimate, reported.tokensIn + reported.tokensOut);
          const costUsd = computeCost(
            this.pricing,
            target.provider,
            target.model,
            reported.tokensIn,
            reported.tokensOut,
            reported.cachedTokensIn ?? 0,
          );
          this.reconcileProviderCost(target, reservation, costUsd);
          this.ledger.record({
            provider: target.provider,
            model: target.model,
            tokensIn: reported.tokensIn,
            tokensOut: reported.tokensOut,
            reasoningTokens: reported.reasoningTokens ?? null,
            cached: false,
            cacheKind: 'none',
            outcome: 'failed',
            savedUsd: 0,
            savedTokensIn: 0,
            savedTokensOut: 0,
            latencyMs: failedLatencyMs,
            costUsd,
            promptVersion: request.promptVersion ?? null,
          });
          // The outcome is known — the provider answered — so the hold is settled at what it reported.
          await this.settleHold(holdId, reported.tokensIn + reported.tokensOut, costUsd);
        } else if (!providerInvoked) {
          // A pre-call refusal cannot have reached the provider.
          this.budget?.release(estimate);
          if (reservation !== undefined) {
            this.providerCaps?.release(route, reservation);
          }
          // No provider call was made; return the durable hold as well as the local reservations.
          await this.releaseHold(holdId);
        } else {
          // No usage is not proof of no spend: the provider may have processed a request whose
          // response was lost. Keep the reservation without presenting it as an actual charge — and
          // leave the durable hold open for the same reason.
          await this.recordUnknownUsage(
            request,
            target,
            unknownReasonOf(error, request),
            estimate,
            reservation,
            failedLatencyMs,
          );
        }
        if (request.signal?.aborted === true) {
          // The caller stopped waiting mid-attempt. What the provider did is unknown, so the
          // reservation is kept as it is above rather than presented as a refund; the error is raised
          // rather than retried or fallen back, because neither would answer the caller's request.
          throw error;
        }
        reason = error instanceof Error ? error.message : 'unknown error';
        if (reported === null && providerInvoked) reason += '; provider usage unknown; any configured reservation remains held';
        if (!isRetryable(error) || attempt === this.retry.maxAttempts) {
          break;
        }
        await this.sleep(this.retry.baseDelayMs * 2 ** (attempt - 1));
        continue;
      }
      // Settlement runs outside the `try`: the tokens are already spent, so a failing ledger or
      // cache write must not be handled as a failed provider call (which would release the budget
      // a second time, discard the result, or pay again on a fallback).
      const settled = this.settleSuccess(
        request,
        target,
        estimate,
        reservation,
        embedding,
        response,
        latencyMs,
      );
      // The local reconciliation is done; the durable hold records the same known outcome. A failure
      // here is counted and warned and leaves the hold open — it cannot cost the caller the result.
      await this.settleHold(holdId, response.tokensIn + response.tokensOut, settled.result.costUsd);
      return settled;
    }
    return { ok: false, reason };
  }

  /** Settles a successful provider response: budget, ledger, caches. Never treated as a provider failure. */
  private settleSuccess(
    request: CompletionRequest,
    target: RouteTarget,
    estimate: number,
    reservation: number | undefined,
    embedding: { vector: number[]; space: string } | undefined,
    response: ProviderCompletionResponse,
    latencyMs: number,
  ): { ok: true; result: CompletionResult } {
    const costUsd = computeCost(
      this.pricing,
      target.provider,
      target.model,
      response.tokensIn,
      response.tokensOut,
      response.cachedTokensIn ?? 0,
    );

    // In-memory accounting first: it cannot fail on I/O, and it must settle exactly once.
    this.budget?.reconcile(estimate, response.tokensIn + response.tokensOut);
    this.reconcileProviderCost(target, reservation, costUsd);

    const result: CompletionResult = {
      text: response.text,
      provider: target.provider,
      model: target.model,
      tokensIn: response.tokensIn,
      tokensOut: response.tokensOut,
      reasoningTokens: response.reasoningTokens,
      ...(response.cachedTokensIn === undefined ? {} : { cachedTokensIn: response.cachedTokensIn }),
      cached: cachedFromKind('none'),
      cacheKind: 'none',
      similarity: null,
      costUsd,
      latencyMs,
      finishReason: response.finishReason,
    };

    // The completion is paid for, so a failing ledger or cache write must never cost the caller the
    // result (a retry would pay again). Each write is isolated and its failure reported, not thrown.
    this.bestEffort('ledger.record', () => {
      this.ledger.record({
        provider: target.provider,
        model: target.model,
        tokensIn: response.tokensIn,
        tokensOut: response.tokensOut,
        reasoningTokens: response.reasoningTokens,
        ...(response.cachedTokensIn === undefined ? {} : { cachedTokensIn: response.cachedTokensIn }),
        cached: cachedFromKind('none'),
        cacheKind: 'none',
        outcome: 'succeeded',
        savedUsd: 0,
        savedTokensIn: 0,
        savedTokensOut: 0,
        latencyMs,
        costUsd,
        promptVersion: request.promptVersion ?? null,
      });
    });
    // Stored under the key of the target that answered, so a fallback's completion is never
    // served to a request whose primary route is a different model.
    this.bestEffort('cache.set', () => {
      this.cache.set(completionCacheKey(request, target), result);
    });
    if (embedding !== undefined) {
      this.bestEffort('semanticCache.insert', () => {
        this.semanticCache?.insert(request, embedding.vector, target, result, embedding.space);
      });
    }
    this.annotate('none', false, 0, null);
    return { ok: true, result };
  }

  /** Bookkeeping errors must not change the provider outcome. */
  private bestEffort(what: string, write: () => void): void {
    try {
      write();
    } catch (error) {
      this.bookkeepingFailures += 1;
      console.warn(
        `model-gateway: ${what} bookkeeping failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Embedding providers report no usage through this port, so uncached calls are refused while a
   * budget or reservation store is active. Cached vectors do not invoke a provider and remain usable.
   */
  async embed(text: string): Promise<number[]> {
    return (await this.embedText(text, true)).vector;
  }

  /**
   * The shared body of {@link embed}. `countTraffic` is false for the gateway's own semantic-lookup
   * embedding: that call is not caller embedding traffic, so it must not move the hit/miss counters
   * a caller reads (the cache saving is still recorded).
   */
  private async embedText(text: string, countTraffic: boolean): Promise<{ vector: number[]; space: string }> {
    const attempts: { provider: string; reason: string }[] = [];
    let refusedUnaccountedCall = false;
    // A hit/miss is counted once per logical call, not once per provider attempted (H2).
    let counted = false;
    const count = (kind: 'hit' | 'miss'): void => {
      if (counted || !countTraffic) {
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
      const cacheModel = embeddingProviderModelKey(provider, model);
      const cached = this.embeddingCache.get(cacheModel, text);
      if (cached !== undefined) {
        count('hit');
        this.embeddingSavedTokens += estimateTokens({ tier: 'S', prompt: text, maxTokens: 0 });
        return { vector: cached, space: cacheModel };
      }
      if (this.budget !== undefined || this.providerCaps !== undefined || this.reservations !== undefined) {
        refusedUnaccountedCall = true;
        continue;
      }
      try {
        const vector = await adapter.embed(text);
        this.embeddingCache.set(cacheModel, text, vector);
        count('miss');
        return { vector, space: cacheModel };
      } catch (error) {
        attempts.push({
          provider,
          reason: error instanceof Error ? error.message : 'unknown error',
        });
      }
    }
    if (refusedUnaccountedCall) {
      throw new GatewayError('embedding provider calls are unavailable while budget or reservation controls are active');
    }
    throw new AllProvidersFailedError(attempts);
  }

  /**
   * Token streaming. The same route, cache, budget and ledger rules as `complete`, delivered as the
   * provider produces them:
   *   - an exact cache hit is yielded whole, with no provider call;
   *   - each target is tried in order; a failure **before the first token** falls through to the next
   *     (a caller has seen nothing yet), a failure after it is thrown (the caller has seen a partial
   *     answer, and splicing a second provider's reply onto it would be a different completion);
   *   - the reservation is settled from the provider's final usage, the ledger and cache are written
   *     as for `complete`; an interrupted stream with unknown usage retains its reservation;
   *   - a target whose adapter cannot stream is called through `complete` and yielded as one chunk.
   */
  async *stream(request: CompletionRequest): AsyncIterable<string> {
    assertNotAborted(request);
    const targets = this.routes[request.tier];
    const primary = targets?.[0];
    if (targets === undefined || primary === undefined) {
      throw new GatewayError(`no route configured for tier ${request.tier}`);
    }
    const attempts: { provider: string; reason: string }[] = [];

    for (const target of targets) {
      assertNotAborted(request);
      const hit = this.exactCacheHit(request, target);
      if (hit !== undefined) {
        yield hit.text;
        return;
      }
      const adapter = this.providers[target.provider];
      if (adapter === undefined) {
        attempts.push({ provider: target.provider, reason: 'adapter not configured' });
        continue;
      }
      const estimate = estimateTokens(this.withDefaultMaxTokens(request));
      if (!canStream(adapter)) {
        const outcome = await this.callTarget(request, target, adapter, estimate, undefined);
        if (outcome.ok) {
          yield outcome.result.text;
          return;
        }
        attempts.push({ provider: target.provider, reason: outcome.reason });
        continue;
      }

      // Retried like `complete` (429/5xx, with backoff) — but only before the first token: once the
      // caller has text, a retry or a fallback would splice a second answer onto the first.
      let lastReason = 'unknown error';
      for (let attempt = 1; attempt <= this.retry.maxAttempts; attempt += 1) {
        // A caller abort is checked here too: a stream that stops midway is not a flake to retry.
        assertNotAborted(request);
        // Keep refusal outside the retry/fallback catch and before any reservation or provider effect.
        await request.beforeProviderAttempt?.(target);
        assertNotAborted(request);
        const effective = this.withDefaultMaxTokens(request);
        const started = this.now();
        // This budget is shared across routes: a refusal must stop, not fall through to another model.
        this.budget?.reserve(estimate);
        const run = this.streamTarget(request, target, adapter, estimate, effective, started);
        let emitted = false;
        try {
          for (;;) {
            const next = await run.next();
            if (next.done === true) {
              return;
            }
            emitted = true;
            yield next.value;
          }
        } catch (error) {
          if (request.signal?.aborted === true) {
            // The caller stopped reading. The inner generator has already settled its reservation as
            // unknown-and-held; retrying or failing over would spend for text nobody is hearing.
            throw error;
          }
          if (error instanceof ReservationHoldError) {
            // No durable hold, so no provider attempt: a retry or a fallback would reach a provider
            // with the same broken store. The inner generator has already returned the reservations.
            throw error;
          }
          if (emitted) {
            throw error;
          }
          lastReason = error instanceof Error ? error.message : 'unknown error';
          if (!isRetryable(error) || attempt === this.retry.maxAttempts) {
            break;
          }
          await this.sleep(this.retry.baseDelayMs * 2 ** (attempt - 1));
        } finally {
          // The caller stopped reading: close the inner stream so it settles its reservation.
          await run.return(undefined);
        }
      }
      attempts.push({ provider: target.provider, reason: lastReason });
    }
    throw new AllProvidersFailedError(attempts);
  }

  /**
   * One streamed attempt against one target, settling its reservation on every exit:
   *   - the final event settles at the real usage (budget, cost cap, ledger, cache);
   *   - a provider error that reported usage is charged for it and recorded as failed, as in
   *     `callTarget`;
   *   - an invoked attempt without reported usage keeps its reservation, whether or not it emitted
   *     text; this holds headroom without recording an estimate as actual provider usage;
   *   - a refusal before the adapter is invoked returns its reservation.
   *
   * With a durable store the hold is opened before the stream starts and settled or released by the
   * same exits: a stream that ended without its usage keeps its hold open, exactly as the local
   * reservation is kept.
   */
  private async *streamTarget(
    request: CompletionRequest,
    target: RouteTarget,
    adapter: ProviderAdapter & { stream: NonNullable<ProviderAdapter['stream']> },
    estimate: number,
    effective: CompletionRequest,
    started: number,
  ): AsyncGenerator<string> {
    let reservation: number | undefined;
    let holdId: string | undefined;
    let settled = false;
    let providerInvoked = false;
    let text = '';
    const unfinished = async (
      reported: ProviderUsage | null,
      reason: UnknownUsageReason,
    ): Promise<void> => {
      if (settled) {
        return;
      }
      // Set before any await: a sink that hangs must not let a second exit record the attempt twice.
      settled = true;
      const latencyMs = this.now() - started;
      if (reported === null) {
        if (!providerInvoked) {
          this.budget?.release(estimate);
          if (reservation !== undefined) {
            this.providerCaps?.release(routeKey(target.provider, target.model), reservation);
          }
          await this.releaseHold(holdId);
        } else {
          // Unknown, not free: the stream was cut short and the provider may have charged for it, so
          // the durable hold stays open with the local reservation.
          await this.recordUnknownUsage(request, target, reason, estimate, reservation, latencyMs);
        }
        return;
      }
      const tokensIn = reported.tokensIn;
      const tokensOut = reported.tokensOut;
      const costUsd = computeCost(
        this.pricing, target.provider, target.model, tokensIn, tokensOut, reported.cachedTokensIn ?? 0,
      );
      this.budget?.reconcile(estimate, tokensIn + tokensOut);
      this.reconcileProviderCost(target, reservation, costUsd);
      this.bestEffort('ledger.record', () => {
        this.ledger.record({
          provider: target.provider,
          model: target.model,
          tokensIn,
          tokensOut,
          reasoningTokens: reported.reasoningTokens ?? null,
          cached: false,
          cacheKind: 'none',
          outcome: 'failed',
          savedUsd: 0,
          savedTokensIn: 0,
          savedTokensOut: 0,
          latencyMs,
          costUsd,
          promptVersion: request.promptVersion ?? null,
        });
      });
      await this.settleHold(holdId, tokensIn + tokensOut, costUsd);
    };
    try {
      reservation = this.reserveProviderCost(effective, target);
      holdId = await this.openHold(effective, target, estimate, reservation);
      assertNotAborted(request);
      providerInvoked = true;
      for await (const event of adapter.stream(this.toProviderRequest(effective, target))) {
        if (event.type === 'text') {
          text += event.text;
          yield event.text;
          continue;
        }
        settled = true;
        const done = this.settleSuccess(
          request,
          target,
          estimate,
          reservation,
          undefined,
          {
            text,
            tokensIn: event.tokensIn,
            tokensOut: event.tokensOut,
            reasoningTokens: event.reasoningTokens,
            ...(event.cachedTokensIn === undefined ? {} : { cachedTokensIn: event.cachedTokensIn }),
            finishReason: event.finishReason,
          },
          this.now() - started,
        );
        await this.settleHold(holdId, event.tokensIn + event.tokensOut, done.result.costUsd);
        return;
      }
      // The provider closed the stream without its final event: an incomplete answer.
      throw new ProviderError(target.provider, 0, 'stream ended without a final event', null, true);
    } catch (error) {
      await unfinished(
        error instanceof ProviderError ? error.usage : null,
        request.signal?.aborted === true ? 'caller-aborted' : 'stream-terminated',
      );
      throw error;
    } finally {
      // Reached unsettled only when the caller stopped reading partway.
      await unfinished(
        null,
        request.signal?.aborted === true ? 'caller-aborted' : 'stream-terminated',
      );
    }
  }

  /** How many best-effort ledger/cache writes failed without changing the provider outcome. */
  bookkeepingFailureCount(): number {
    return this.bookkeepingFailures;
  }

  /**
   * How many unknown-usage sink writes failed. Non-zero is a warning to read, never a change to a
   * call's outcome: the attempt is still held and still recorded in the ledger.
   */
  unknownUsageSinkFailureCount(): number {
    return this.unknownUsageSinkFailures;
  }

  /**
   * How many durable hold writes (settle or release) failed. Non-zero is a warning to read, never a
   * change to a call's outcome: the hold stays open, so the route keeps the headroom reserved.
   */
  reservationStoreFailureCount(): number {
    return this.reservationStoreFailures;
  }

  /**
   * Records one invoked attempt whose usage nobody reported.
   *
   * Three things happen in a fixed order, and the order is the guarantee:
   *   1. the in-memory ledger record (synchronous, cannot fail on I/O) — the record that exists even
   *      when the sink is absent, fails or hangs;
   *   2. the optional durable sink, awaited, with its own failure counted and warned, never thrown;
   *   3. the warning that the attempt's actual cost is unknown and the reservation is still held.
   *
   * Nothing here is added to `ledger.record` or reconciled against a cost cap: an estimate is not a
   * known cost, so the priced ledger does not move and the reservation stays held.
   */
  private async recordUnknownUsage(
    request: CompletionRequest,
    target: RouteTarget,
    reason: UnknownUsageReason,
    estimatedTokens: number,
    estimatedUsd: number | undefined,
    latencyMs: number,
  ): Promise<void> {
    this.bestEffort('ledger.recordUnknown', () => {
      this.ledger.recordUnknown?.({
        provider: target.provider, model: target.model, estimatedTokens,
        estimatedUsd: estimatedUsd ?? null, latencyMs, promptVersion: request.promptVersion ?? null,
      });
    });
    const sink = this.unknownUsageSink;
    if (sink !== undefined) {
      try {
        await sink.record({
          provider: target.provider,
          model: target.model,
          route: routeKey(target.provider, target.model),
          tier: request.tier,
          reason,
          estimatedTokens,
          estimatedUsd: estimatedUsd ?? null,
          latencyMs,
          promptVersion: request.promptVersion ?? null,
          ...(request.runId === undefined ? {} : { runId: request.runId }),
          ...(request.stage === undefined ? {} : { stage: request.stage }),
          at: new Date(this.now()).toISOString(),
        });
      } catch (error) {
        // Recorded and reported, not raised: the provider outcome is already decided, and a store that
        // refused the write must not make the caller believe the call failed differently.
        this.unknownUsageSinkFailures += 1;
        console.warn(
          `model-gateway: unknown-usage sink did not record ${target.provider}/${target.model} ` +
            `(${reason}): ${describeUnknownUsageSinkFailure(error)} — the in-process record is kept`,
        );
      }
    }
    console.warn(
      `model-gateway: ${target.provider}/${target.model} ended without reported usage; ` +
        'actual cost is unknown and any budget reservation remains held in this process',
    );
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

  headroom(request: CompletionRequest): CallHeadroom | undefined {
    const target = this.routes[request.tier]?.[0];
    const caps = this.providerCaps;
    if (target === undefined || caps?.remainingUsd === undefined) {
      return undefined;
    }
    const remainingUsd = caps.remainingUsd(routeKey(target.provider, target.model));
    if (remainingUsd === null) {
      return undefined;
    }
    const price = boundingPrice(this.pricing, target.provider, target.model);
    return {
      // An unpriced route is refused under a cap, so its worst case is unbounded.
      worstCaseUsd:
        price === undefined
          ? Number.POSITIVE_INFINITY
          : upperBoundCost(price, estimateTokens(this.withDefaultMaxTokens(request))),
      remainingUsd,
    };
  }

  /**
   * Reserves an estimated route cost, or `undefined` when no cap is configured. An exact model price
   * is required: another model's rate cannot bound this model's charges. Token estimates and configured
   * prices still cannot guarantee the provider's final bill.
   */
  private reserveProviderCost(request: CompletionRequest, target: RouteTarget): number | undefined {
    const caps = this.providerCaps;
    if (caps === undefined) {
      return undefined;
    }
    const price = boundingPrice(this.pricing, target.provider, target.model);
    if (price === undefined) {
      throw new GatewayError(
        `no pricing for provider '${target.provider}' (model '${target.model}') — a configured cost cap cannot bound an unpriced route`,
      );
    }
    const estimate = upperBoundCost(price, estimateTokens(request));
    caps.reserve(routeKey(target.provider, target.model), estimate);
    return estimate;
  }

  /**
   * Replaces a reservation with the cost estimated from reported usage. The guard above requires an
   * exact model price whenever provider caps are configured.
   */
  private reconcileProviderCost(
    target: RouteTarget,
    reservation: number | undefined,
    costUsd: number | null,
  ): void {
    if (reservation === undefined) {
      return;
    }
    // Never release headroom if a price disappeared after the pre-call reservation.
    if (costUsd === null) return;
    const route = routeKey(target.provider, target.model);
    const priced = this.pricing.some(
      (entry) => entry.provider === target.provider && entry.model === target.model,
    );
    this.providerCaps?.release(route, reservation);
    this.providerCaps?.reconcile(route, priced ? costUsd : reservation);
  }

  /**
   * Writes the durable hold for one attempt, or `undefined` when no store is configured. The caller
   * has already taken the local reservations, so a store that refuses the write must undo them — this
   * raises {@link ReservationHoldError} and the caller releases; the provider is never called.
   */
  private async openHold(
    request: CompletionRequest,
    target: RouteTarget,
    estimatedTokens: number,
    estimatedUsd: number | undefined,
  ): Promise<string | undefined> {
    const store = this.reservations;
    if (store === undefined) {
      return undefined;
    }
    const route = routeKey(target.provider, target.model);
    try {
      const opened = await store.open({
        route,
        provider: target.provider,
        model: target.model,
        estimatedTokens,
        // `null`, not `0`: with no configured cost cap nothing was reserved in USD, and a zero would
        // read as "this route's hold costs nothing".
        estimatedUsd: estimatedUsd ?? null,
        ...(request.runId === undefined ? {} : { runId: request.runId }),
        ...(request.stage === undefined ? {} : { stage: request.stage }),
      });
      return opened.id;
    } catch (error) {
      throw new ReservationHoldError(
        `the durable reservation hold for '${route}' could not be written, so the provider was not ` +
          `called: ${describeReservationStoreFailure(error)}`,
      );
    }
  }

  /**
   * Records a known outcome on the hold. Runs after the in-memory reconciliation, so the local books
   * are settled whether or not the store answers; a failure is counted and warned and leaves the hold
   * open, which holds the route's headroom for longer. It never changes the call's outcome.
   */
  private async settleHold(
    holdId: string | undefined,
    actualTokens: number,
    actualUsd: number | null,
  ): Promise<void> {
    const store = this.reservations;
    if (store === undefined || holdId === undefined) {
      return;
    }
    if (actualUsd === null) {
      console.warn(`model-gateway: reservation hold '${holdId}' remains open: model price is unknown`);
      return;
    }
    try {
      await store.settle(holdId, { actualTokens, actualUsd });
    } catch (error) {
      this.reservationStoreFailures += 1;
      console.warn(
        `model-gateway: reservation hold '${holdId}' could not be settled ` +
          `(${describeReservationStoreFailure(error)}) — it stays open and keeps its route's headroom reserved`,
      );
    }
  }

  /** Returns a hold for an attempt that will not spend. A failure is a warning: the hold stays open. */
  private async releaseHold(holdId: string | undefined): Promise<void> {
    const store = this.reservations;
    if (store === undefined || holdId === undefined) {
      return;
    }
    try {
      await store.release(holdId);
    } catch (error) {
      this.reservationStoreFailures += 1;
      console.warn(
        `model-gateway: reservation hold '${holdId}' could not be released ` +
          `(${describeReservationStoreFailure(error)}) — it stays open and keeps its route's headroom reserved`,
      );
    }
  }

  /**
   * A read of the exact cache under one target's key, symmetric with the write in `callTarget`. The
   * target is part of the key, so the lookup must name the target (the primary first, then each
   * fallback), not a fixed one — otherwise a fallback's stored completion is never looked up.
   */
  private exactCacheHit(
    request: CompletionRequest,
    target: RouteTarget,
  ): CompletionResult | undefined {
    const stored = this.cache.get(completionCacheKey(request, target));
    if (stored === undefined) {
      return undefined;
    }
    const result: CompletionResult = {
      ...stored,
      cached: true,
      cacheKind: 'exact',
      similarity: null,
      costUsd: 0,
      // No provider was called, so the result's latency agrees with the ledger's 0 (a hit is not the
      // original call's latency).
      latencyMs: 0,
    };
    this.recordHit(request, result, stored.costUsd, stored.tokensIn, stored.tokensOut);
    return result;
  }

  private recordHit(
    request: CompletionRequest,
    result: CompletionResult,
    savedUsd: number | null,
    savedTokensIn: number,
    savedTokensOut: number,
  ): void {
    this.ledger.record({
      provider: result.provider,
      model: result.model,
      tokensIn: 0,
      tokensOut: 0,
      // A cache hit spends nothing, and the provider reported no reasoning for it.
      reasoningTokens: null,
      cached: cachedFromKind(result.cacheKind),
      cacheKind: result.cacheKind,
      outcome: 'succeeded',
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
    savedUsd: number | null,
    similarity: number | null,
  ): void {
    if (this.span === undefined) {
      return;
    }
    this.span.setAttribute(CACHE_ATTRIBUTES.kind, kind);
    this.span.setAttribute(CACHE_ATTRIBUTES.hit, hit);
    // A span may be reused, so consumers must check this flag before a saved-USD attribute.
    this.span.setAttribute(CACHE_ATTRIBUTES.savedUsdKnown, savedUsd !== null);
    if (savedUsd !== null) this.span.setAttribute(CACHE_ATTRIBUTES.savedUsd, savedUsd);
    // Always set, with `0` as the "no semantic similarity" sentinel: leaving it unset when there is
    // no value makes a non-cache call and a semantic hit with a missing score indistinguishable.
    this.span.setAttribute(CACHE_ATTRIBUTES.similarity, similarity ?? 0);
  }

  /** Semantic lookup embeds the prompt; a failure to embed simply skips the semantic cache. */
  private async tryEmbed(text: string): Promise<{ vector: number[]; space: string } | undefined> {
    try {
      // Not caller embedding traffic: the semantic lookup is the gateway's own work.
      return await this.embedText(text, false);
    } catch {
      return undefined;
    }
  }

  /**
   * The request as the provider should see it: an unnamed `max_tokens` becomes the configured
   * default, and the ceiling is clamped to `MAX_TOKENS_PER_CALL`. The clamp is what keeps the sent
   * request and the reservation in agreement — `estimateTokens` reserves the prompt estimate plus
   * at most `MAX_TOKENS_PER_CALL` output tokens.
   */
  private withDefaultMaxTokens(request: CompletionRequest): CompletionRequest {
    const requested = request.maxTokens ?? this.defaultMaxTokens;
    const maxTokens = Math.min(requested, MAX_TOKENS_PER_CALL);
    return maxTokens === request.maxTokens ? request : { ...request, maxTokens };
  }

  private toProviderRequest(
    request: CompletionRequest,
    target: { provider: string; model: string },
  ): ProviderCompletionRequest {
    return {
      model: target.model,
      prompt: request.prompt,
      ...(request.system !== undefined ? { system: request.system } : {}),
      ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.seed !== undefined ? { seed: request.seed } : {}),
      ...(request.responseFormat !== undefined ? { responseFormat: request.responseFormat } : {}),
      ...(request.reasoningEffort !== undefined ? { reasoningEffort: request.reasoningEffort } : {}),
      // Forwarded to the adapter, which forwards it to its transport. It is not part of the request
      // body either adapter serialises.
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      // Route-scoped so a fallback target cannot replay the previous target's idempotency key. The
      // adapter decides whether its provider supports the header; Anthropic does not today.
      ...(request.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: `${request.idempotencyKey}:${target.provider}:${target.model}` }),
    };
  }
}
