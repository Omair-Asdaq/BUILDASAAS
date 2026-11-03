import type { ModelTier } from '@buildasaas/shared-types';

import type { CacheKind } from './cache.js';

/** Identifiers for the provider adapters the gateway can route to. */
export type ProviderId = 'anthropic' | 'openai' | 'google' | 'local';

/**
 * The provider's structured-output request, as an explicit opt-in. Only `json_object` is wired, and
 * the OpenAI wire accepts it only when the prompt contains the word "JSON" — which the coder
 * instruction already does.
 */
export interface ResponseFormat {
  type: 'json_object';
}

/** How hard a reasoning model may think before it answers (`reasoning_effort` on the OpenAI wire). */
export type ReasoningEffort = 'low' | 'medium' | 'high';

/**
 * A gateway request. `promptVersion` is part of the cache key so a prompt change can
 * never reuse a stale completion (see `docs/ARCHITECTURE-IMPROVEMENTS.md` §3.2).
 */
export interface CompletionRequest {
  tier: ModelTier;
  prompt: string;
  system?: string;
  maxTokens?: number;
  temperature?: number;
  seed?: number;
  promptVersion?: string;
  /** Isolation scope for cache hits; a hit may never cross scopes. Defaults to `'global'`. */
  cacheScope?: string;
  /**
   * Attribution for the durable unknown-usage record (`UnknownUsageSink`), when the caller knows which
   * run and stage it is calling for. Never sent to a provider and never part of a cache key: it names
   * who asked, not what was asked, so it cannot change a hit.
   */
  runId?: string;
  /** See `runId`: the stage the call belongs to, when the caller has one. */
  stage?: string;
  /** Explicit opt-in for the semantic cache; the default is off. */
  semanticEligible?: boolean;
  /** Trusted caller's pre-effect check, run before every provider attempt; never sent to the provider. */
  beforeProviderAttempt?: (target: { provider: string; model: string }) => void | Promise<void>;
  /**
   * A stable fence for one **logical** provider call, forwarded by the gateway to adapters that support
   * provider-side idempotency. The gateway retries within the call with the same key, and adds the route
   * so a fallback to another provider/model cannot reuse it. Absent, the behaviour is unchanged; a
   * provider that does not support idempotency ignores it (the adapter decides).
   */
  idempotencyKey?: string;
  /**
   * The caller's abort, when it has one. The transport combines it with its own per-request timeout, so
   * either ends the call; a caller abort also stops the fallback chain rather than spending on the next
   * provider. Absent — every caller that has no cancellation to offer — leaves the timeout as it was.
   */
  signal?: AbortSignal;
  /**
   * Explicit opt-in for the provider's JSON output mode. Absent — which is every existing caller —
   * leaves the request body unchanged and the provider on its own default.
   */
  responseFormat?: ResponseFormat;
  /**
   * Explicit opt-in to bound a reasoning model's thinking, sent as `reasoning_effort` by the
   * OpenAI-compatible adapter. Absent — every existing caller — leaves the provider's default. Measured
   * 2026-10-17 on GLM 5.3 Flash: a QA prompt at the default reasoned through all 16,384 tokens and
   * returned nothing (158 s); at `low` it answered in 991 tokens (13 s).
   */
  reasoningEffort?: ReasoningEffort;
}

export interface CompletionResult {
  text: string;
  provider: ProviderId;
  model: string;
  tokensIn: number;
  tokensOut: number;
  /**
   * The reasoning tokens the provider reported *beside* `completion_tokens`, or `null` when it
   * reported no breakdown. `tokensOut` includes them either way — they share the `max_tokens` budget
   * and the output rate — so this is the only place they are visible on their own.
   */
  reasoningTokens: number | null;
  /** Of `tokensIn`, the tokens the provider served from its prompt cache (priced at the cached rate). */
  cachedTokensIn?: number;
  cached: boolean;
  /** How this result was produced. Only `'exact'` is a deterministic replay boundary. */
  cacheKind: CacheKind;
  /** Cosine similarity to the request embedding for a `'semantic'` hit; `null` otherwise. */
  similarity: number | null;
  /** Estimated from configured prices; null when this model has no price. Not an invoice. */
  costUsd: number | null;
  latencyMs: number;
  /**
   * The provider's own completion status. `length` (OpenAI) and `max_tokens` (Anthropic) mean the
   * reply stopped at the token ceiling, so what it carries is **incomplete**: a truncated reply is an
   * unfinished answer, never a malformed-but-complete one. `null` means the provider said nothing.
   */
  finishReason: string | null;
}

/** One hop in a tier's fallback chain. */
export interface RouteTarget {
  provider: ProviderId;
  model: string;
}

/**
 * The identity of a route: the provider **and** the model that answers it. Two models behind one
 * provider are two routes, so per-route accounting (`ProviderCostCaps`) and the cache keys treat
 * them as distinct rather than interchangeable.
 */
export type RouteKey = `${ProviderId}|${string}`;

export function routeKey(provider: ProviderId, model: string): RouteKey {
  return `${provider}|${model}`;
}

export interface ProviderCompletionRequest {
  model: string;
  prompt: string;
  system?: string;
  maxTokens?: number;
  temperature?: number;
  seed?: number;
  responseFormat?: ResponseFormat;
  reasoningEffort?: ReasoningEffort;
  /**
   * The caller's abort, forwarded by the gateway so an adapter's transport can end a call in flight.
   * Never serialised into the provider's request body.
   */
  signal?: AbortSignal;
  /**
   * Provider-side idempotency key, when the adapter supports one. Already route-scoped by the gateway;
   * never serialised into the request body.
   */
  idempotencyKey?: string;
}

export interface ProviderCompletionResponse {
  text: string;
  tokensIn: number;
  tokensOut: number;
  /** See `CompletionResult.reasoningTokens`: reported separately, already part of `tokensOut`. */
  reasoningTokens: number | null;
  /** See `CompletionResult.cachedTokensIn`. */
  cachedTokensIn?: number;
  /** The provider's own stop status, or `null` when it reported none. See `CompletionResult`. */
  finishReason: string | null;
}

/** One piece of a streamed completion: a text delta, then exactly one `done` carrying the usage. */
export type ProviderStreamEvent =
  { type: 'text'; text: string } | ({ type: 'done' } & Omit<ProviderCompletionResponse, 'text'>);

export interface ProviderAdapter {
  readonly id: ProviderId;
  /** Embedding model identifier when the adapter supports embeddings; part of the embed cache key. */
  readonly embedModel?: string;
  complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResponse>;
  /**
   * Token streaming, when the provider supports it. A provider error before the first event throws a
   * `ProviderError` exactly as `complete` would; the stream ends with one `done` event.
   */
  stream?(request: ProviderCompletionRequest): AsyncIterable<ProviderStreamEvent>;
  embed(text: string): Promise<number[]>;
}
