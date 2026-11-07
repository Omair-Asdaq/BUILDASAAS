import { describe, expect, it } from 'vitest';

import { LocalModelEmbedder } from './local-embedder.js';

// verify-db:requires LOCAL_EMBEDDING=1 — downloads/loads the pinned ONNX model on first use.
const enabled = process.env.LOCAL_EMBEDDING === '1';

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

describe.skipIf(!enabled)('local semantic embedder', () => {
  it('returns 384 dimensions and ranks related text above unrelated text', async () => {
    const embedder = new LocalModelEmbedder();
    const [invoice, billing, banana] = await Promise.all([
      embedder.embed('automate invoice collection for finance teams'),
      embedder.embed('billing and accounts receivable software'),
      embedder.embed('a tropical banana smoothie recipe'),
    ]);
    expect(invoice).toHaveLength(384);
    expect(billing).toHaveLength(384);
    expect(banana).toHaveLength(384);
    expect(cosine(invoice, billing)).toBeGreaterThan(cosine(invoice, banana));
  }, 180_000);
});
