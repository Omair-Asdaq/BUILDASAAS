import { VECTOR_DIMS } from '@buildasaas/memory';
import { describe, expect, it } from 'vitest';

import { buildEmbedder } from './index.js';

describe('memory embedder', () => {
  it('produces vectors of exactly the stored width (B3)', () => {
    const embedder = buildEmbedder();

    expect(embedder.dimensions).toBe(VECTOR_DIMS);
    const vector = embedder.embed('invoices are slow to export');
    expect(vector).toHaveLength(VECTOR_DIMS);
    expect(vector.every((value) => Number.isFinite(value))).toBe(true);
  });

  it('is deterministic, so an embedding is reproducible', () => {
    expect(buildEmbedder().embed('same text')).toEqual(buildEmbedder().embed('same text'));
  });
});
