import type { TrustLabel } from '@buildasaas/shared-types';

export type MemoryKind = 'episodic' | 'semantic' | 'procedural';

/** Fixed embedding dimension for the pgvector column and HNSW index. */
export const VECTOR_DIMS = 1536;

/**
 * The embedding port the knowledge plane uses. Structural, so a model-gateway-backed embedder, a
 * local deterministic embedder, or a test double all satisfy it without this package depending on a
 * provider. `model` is part of every stored vector's key and every retrieval-cache key.
 */
export interface RetrievalEmbedder {
  readonly model: string;
  readonly dimensions: number;
  embed(text: string): Promise<number[]>;
}

export interface MemoryRecord {
  id: string;
  kind: MemoryKind;
  summary: string;
  trustLabel: TrustLabel;
  provenanceRef: string | null;
  sourceRunId: string | null;
  pii: boolean;
  ttlAt: string | null;
  consolidatedFrom: string[];
  createdAt: string;
}

export interface RememberInput {
  kind: MemoryKind;
  summary: string;
  trustLabel: TrustLabel;
  provenanceRef?: string | null;
  sourceRunId?: string | null;
  /** R62 — the project this memory belongs to; NULL means it belongs to no project. */
  projectId?: string | null;
  ttlAt?: string | null;
  embedding?: number[];
  embeddingModel?: string;
}

export interface MemorySearchResult extends MemoryRecord {
  /** Cosine distance to the query vector (0 = identical direction). */
  distance: number;
}

export interface MemoryStore {
  remember(input: RememberInput): Promise<MemoryRecord>;
  /**
   * R62 — the single-row read obeys the same scope as {@link MemoryStore.search}/{@link
   * MemoryStore.recent}: with a project id, only that project's rows; without one, only rows that
   * belong to no project, so an unscoped `get` fails closed.
   */
  get(id: string, projectId?: string): Promise<MemoryRecord | null>;
  /**
   * R62 — with a project id, only that project's rows; without one, only rows that belong to no
   * project, so an unscoped read cannot be served another project's memory. The same rule governs
   * {@link MemoryStore.recent}.
   */
  search(embedding: number[], limit?: number, projectId?: string): Promise<MemorySearchResult[]>;
  recent(limit?: number, projectId?: string): Promise<MemoryRecord[]>;
}

/**
 * Procedural (operating) memory must never be written from untrusted content
 * (`docs/ARCHITECTURE-IMPROVEMENTS.md` §2.7).
 */
export function canPromoteToProcedural(record: {
  trustLabel: TrustLabel;
  provenanceRef: string | null;
}): boolean {
  return record.trustLabel === 'trusted' && record.provenanceRef !== null;
}
