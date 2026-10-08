import { VECTOR_DIMS } from '@buildasaas/memory';
import { HashingEmbedder } from '@buildasaas/research';
import type { Embedder } from '@buildasaas/research';

/**
 * Builds the embedder used for memory ingestion.
 *
 * `pgvector` stores `vector(VECTOR_DIMS)` (1536), and `PostgresMemoryStore` rejects any other
 * width — so an embedder of the wrong dimension is a wiring bug that fails at the first write.
 * This is the one place the width is chosen, and it is the storage width.
 *
 * The hashing embedder is a **placeholder**, not semantics: it is deterministic and offline, which
 * keeps ingestion testable, but it encodes token overlap rather than meaning. Swapping it for a
 * model-backed embedder is `docs/MEMORY.md` §10.
 */
export function buildEmbedder(): Embedder {
  return new HashingEmbedder(VECTOR_DIMS);
}
