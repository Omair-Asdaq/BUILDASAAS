import {
  DefaultModelGateway,
  InMemoryCompletionCache,
  InMemoryCostLedger,
  InMemoryEmbeddingCache,
  InMemorySemanticCache,
  OpenAiAdapter,
  defaultTransport,
} from '@buildasaas/model-gateway';
import type { BudgetCheck, ModelGateway, Transport } from '@buildasaas/model-gateway';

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
}

/**
 * Builds the model gateway with its three caches. Configuration is a parameter, not read from the
 * environment here, so this stays callable from tests without env setup.
 */
export function buildGateway(config: ModelConfig, options: GatewayOptions = {}): ModelGateway {
  const semantic =
    options.semantic === true
      ? {
          semanticCache: new InMemorySemanticCache({
            ...(options.semanticThreshold === undefined ? {} : { threshold: options.semanticThreshold }),
          }),
        }
      : {};

  return new DefaultModelGateway({
    providers: {
      openai: new OpenAiAdapter({
        apiKey: config.apiKey,
        baseUrl: config.baseUrl,
        transport: options.transport ?? defaultTransport,
      }),
    },
    routes: { M: [{ provider: 'openai', model: config.model }], L: [{ provider: 'openai', model: config.model }] },
    cache: new InMemoryCompletionCache({
      ...(options.cacheMaxEntries === undefined ? {} : { maxEntries: options.cacheMaxEntries }),
      ...(options.cacheTtlMs === undefined ? {} : { ttlMs: options.cacheTtlMs }),
    }),
    embeddingCache: new InMemoryEmbeddingCache(),
    ledger: new InMemoryCostLedger(),
    ...(options.budget === undefined ? {} : { budget: options.budget }),
    ...semantic,
    pricing: [
      {
        provider: 'openai',
        model: config.model,
        inputPerMillion: options.pricePerMillion?.input ?? 0,
        outputPerMillion: options.pricePerMillion?.output ?? 0,
      },
    ],
  });
}
