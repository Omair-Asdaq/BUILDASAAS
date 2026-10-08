import type { TrustLabel } from '@buildasaas/shared-types';

export type MemoryKind = 'episodic' | 'semantic' | 'procedural';

/** Fixed embedding dimension for the pgvector column and HNSW index. */
export const VECTOR_DIMS = 1536;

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
  get(id: string): Promise<MemoryRecord | null>;
  search(embedding: number[], limit?: number): Promise<MemorySearchResult[]>;
  recent(limit?: number): Promise<MemoryRecord[]>;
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
