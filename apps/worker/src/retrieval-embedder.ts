import { HashingEmbedder } from '@buildasaas/research';
import { VECTOR_DIMS } from '@buildasaas/memory';
import type { RetrievalEmbedder } from '@buildasaas/memory';

import type { WorkerModelGateways } from './agent-path.js';
import { LOCAL_EMBEDDING_DIMS, LOCAL_EMBEDDING_MODEL, LocalModelEmbedder } from './local-embedder.js';

export interface SemanticRetrievalConfig {
  provider: 'local' | 'local-model' | 'gateway';
  model: string;
  dimensions: number;
  timeoutMs: number;
  cacheDir?: string;
}

function positiveInt(value: string | undefined, fallback: number): number {
  const raw = (value ?? '').trim();
  if (raw === '') return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new Error(`SEMANTIC_RETRIEVAL_TIMEOUT_MS must be a positive integer (got '${raw}')`);
  }
  return Number(raw);
}

/**
 * `SEMANTIC_RETRIEVAL` selects how knowledge-plane vectors are produced:
 * - unset/0: lexical retrieval only (the historical default);
 * - `local`/1: a deterministic 1536-dimension hashing embedder — the vector path is real and
 *   pgvector-backed, but the signal is lexical, not semantic;
 * - `gateway`: the configured model gateway's embedding route. It requires `MODEL_*` and an
 *   OpenAI-compatible `/v1/embeddings` endpoint.
 *
 * The distinction matters: a provider without embeddings must not be described as semantic recall.
 */
export function loadSemanticRetrievalConfig(
  env: NodeJS.ProcessEnv = process.env,
): SemanticRetrievalConfig | undefined {
  const mode = (env.SEMANTIC_RETRIEVAL ?? '').trim().toLowerCase();
  if (mode === '' || mode === '0' || mode === 'off') {
    return undefined;
  }
  if (mode === '1' || mode === 'local') {
    return {
      provider: 'local',
      model: 'hashing-1536',
      dimensions: VECTOR_DIMS,
      timeoutMs: positiveInt(env.SEMANTIC_RETRIEVAL_TIMEOUT_MS, 5_000),
    };
  }
  if (mode === 'local-model') {
    const cacheDir = (env.SEMANTIC_MODEL_CACHE_DIR ?? '').trim();
    return {
      provider: 'local-model',
      model: (env.SEMANTIC_LOCAL_MODEL ?? '').trim() || LOCAL_EMBEDDING_MODEL,
      dimensions: LOCAL_EMBEDDING_DIMS,
      // The first call downloads and initialises ONNX; later calls are milliseconds.
      timeoutMs: positiveInt(env.SEMANTIC_RETRIEVAL_TIMEOUT_MS, 60_000),
      ...(cacheDir === '' ? {} : { cacheDir }),
    };
  }
  if (mode === 'gateway' || mode === 'provider') {
    return {
      provider: 'gateway',
      model: (env.SEMANTIC_EMBED_MODEL ?? '').trim() || 'text-embedding-3-small',
      dimensions: VECTOR_DIMS,
      timeoutMs: positiveInt(env.SEMANTIC_RETRIEVAL_TIMEOUT_MS, 5_000),
    };
  }
  throw new Error(
    `SEMANTIC_RETRIEVAL must be unset, 1/local, local-model, or gateway (got '${mode}')`,
  );
}

/** Builds the production embedder. A missing gateway is a configuration error, not a fallback. */
export function createRetrievalEmbedder(
  config: SemanticRetrievalConfig,
  gateways: WorkerModelGateways | undefined,
): RetrievalEmbedder {
  if (config.provider === 'local') {
    const hashing = new HashingEmbedder(config.dimensions);
    return {
      model: config.model,
      dimensions: config.dimensions,
      embed: (text: string) => Promise.resolve(hashing.embed(text)),
    };
  }
  if (config.provider === 'local-model') {
    return new LocalModelEmbedder({
      model: config.model,
      ...(config.cacheDir === undefined ? {} : { cacheDir: config.cacheDir }),
    });
  }
  if (gateways === undefined) {
    throw new Error('SEMANTIC_RETRIEVAL=gateway requires MODEL_* for the embedding route');
  }
  return {
    model: config.model,
    dimensions: config.dimensions,
    embed: (text: string) => gateways.coder.embed(text),
  };
}
