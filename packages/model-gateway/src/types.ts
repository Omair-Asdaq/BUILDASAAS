import type { ModelTier } from '@buildasaas/shared-types';

import type { CacheKind } from './cache.js';

/** Identifiers for the provider adapters the gateway can route to. */
export type ProviderId = 'anthropic' | 'openai' | 'google' | 'local';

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
  /** Explicit opt-in for the semantic cache; the default is off. */
  semanticEligible?: boolean;
}

export interface CompletionResult {
  text: string;
  provider: ProviderId;
  model: string;
  tokensIn: number;
  tokensOut: number;
  cached: boolean;
  /** How this result was produced. Only `'exact'` is a deterministic replay boundary. */
  cacheKind: CacheKind;
  /** Cosine similarity to the request embedding for a `'semantic'` hit; `null` otherwise. */
  similarity: number | null;
  costUsd: number;
  latencyMs: number;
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
}

export interface ProviderCompletionResponse {
  text: string;
  tokensIn: number;
  tokensOut: number;
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  /** Embedding model identifier when the adapter supports embeddings; part of the embed cache key. */
  readonly embedModel?: string;
  complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResponse>;
  embed(text: string): Promise<number[]>;
}
