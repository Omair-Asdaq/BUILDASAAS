import { VECTOR_DIMS } from '@buildasaas/memory';
import type { RetrievalEmbedder } from '@buildasaas/memory';
import type { ModelGateway } from '@buildasaas/model-gateway';
import { HashingEmbedder } from '@buildasaas/research';
import type { Embedder } from '@buildasaas/research';

/**
 * The deterministic, offline embedder. It encodes token overlap, not meaning, so it is the fallback
 * for dry runs and tests — never the production semantic route. Its width is the storage width:
 * `pgvector` holds `vector(1536)` and a different width fails the first write.
 */
export function buildEmbedder(): Embedder {
  return new HashingEmbedder(VECTOR_DIMS);
}

/**
 * The production embedder, backed by the configured model gateway's embedding route. The worker uses
 * `apps/worker/src/retrieval-embedder.ts`, which wraps the same gateway; this export keeps the
 * orchestrator app's builder honest instead of presenting the hashing fallback as semantics.
 */
export function buildModelEmbedder(
  gateway: ModelGateway,
  model = 'text-embedding-3-small',
): RetrievalEmbedder {
  return {
    model,
    dimensions: VECTOR_DIMS,
    embed: (text: string) => gateway.embed(text),
  };
}
