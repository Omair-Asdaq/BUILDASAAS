import {
  AnthropicAdapter,
  DefaultModelGateway,
  InMemoryCompletionCache,
  InMemoryCostLedger,
  InMemoryEmbeddingCache,
  InMemorySemanticCache,
  OpenAiAdapter,
  defaultTransport,
} from '@buildasaas/model-gateway';
import type {
  BudgetCheck,
  ModelGateway,
  ProviderAdapter,
  Transport,
  UnknownUsageSink,
} from '@buildasaas/model-gateway';

import type { ModelConfig } from './config.js';

export interface GatewayOptions {
  /** Injectable transport for tests; defaults to the SSRF-guarded transport. */
  transport?: Transport;
  budget?: BudgetCheck;
  cacheMaxEntries?: number;
  cacheTtlMs?: number;
  /** Semantic (prompt-similarity) cache; off unless enabled. */
  semantic?: boolean;
  semanticThreshold?: number;
  pricePerMillion?: { input: number; output: number };
  /**
   * Durable unknown-usage record, when a store is available. Off unless provided: the caller decides,
   * because a gateway built without a database must keep working exactly as before.
   */
  unknownUsageSink?: UnknownUsageSink;
}

/**
 * Builds the model gateway with its three caches. Configuration is a parameter, not read from the
 * environment here, so this stays callable from tests without env setup.
 *
 * The adapter follows `MODEL_PROVIDER` — `openai` and `anthropic` are both wired, so configuring the
 * second provider is a configuration change and not a code change.
 */
export function buildGateway(config: ModelConfig, options: GatewayOptions = {}): ModelGateway {
  // A budget enforced against prices that default to zero would never trip: cost would always be 0.
  // Refuse the combination rather than installing a ceiling that cannot stop anything.
  if (options.budget !== undefined && options.pricePerMillion === undefined) {
    throw new Error(
      'buildGateway: pricePerMillion is required when a budget is enforced — pricing at zero would never trip it',
    );
  }
  const transport = options.transport ?? defaultTransport;
  const adapter: ProviderAdapter =
    config.provider === 'anthropic'
      ? new AnthropicAdapter({ apiKey: config.apiKey, baseUrl: config.baseUrl, transport })
      : new OpenAiAdapter({ apiKey: config.apiKey, baseUrl: config.baseUrl, transport });

  const semantic =
    options.semantic === true
      ? {
          semanticCache: new InMemorySemanticCache({
            ...(options.semanticThreshold === undefined ? {} : { threshold: options.semanticThreshold }),
          }),
        }
      : {};

  return new DefaultModelGateway({
    providers: { [config.provider]: adapter },
    routes: {
      M: [{ provider: config.provider, model: config.model }],
      L: [{ provider: config.provider, model: config.model }],
    },
    cache: new InMemoryCompletionCache({
      ...(options.cacheMaxEntries === undefined ? {} : { maxEntries: options.cacheMaxEntries }),
      ...(options.cacheTtlMs === undefined ? {} : { ttlMs: options.cacheTtlMs }),
    }),
    embeddingCache: new InMemoryEmbeddingCache(),
    ledger: new InMemoryCostLedger(),
    ...(options.unknownUsageSink === undefined
      ? {}
      : { unknownUsageSink: options.unknownUsageSink }),
    ...(options.budget === undefined ? {} : { budget: options.budget }),
    ...semantic,
    pricing: [
      {
        provider: config.provider,
        model: config.model,
        inputPerMillion: options.pricePerMillion?.input ?? 0,
        outputPerMillion: options.pricePerMillion?.output ?? 0,
      },
    ],
  });
}
