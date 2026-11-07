import type { ModelGateway } from '@buildasaas/model-gateway';
import { describe, expect, it } from 'vitest';

import type { WorkerModelGateways } from './agent-path.js';
import {
  createRetrievalEmbedder,
  loadSemanticRetrievalConfig,
} from './retrieval-embedder.js';

const gateways = (embed: (text: string) => Promise<number[]>): WorkerModelGateways =>
  ({
    coder: { embed } as unknown as ModelGateway,
    reviewer: { embed } as unknown as ModelGateway,
    reviewerConfigured: false,
    tier: 'L',
  });

describe('semantic retrieval configuration', () => {
  it('is off by default and validates the mode', () => {
    expect(loadSemanticRetrievalConfig({})).toBeUndefined();
    expect(loadSemanticRetrievalConfig({ SEMANTIC_RETRIEVAL: '0' })).toBeUndefined();
    expect(() => loadSemanticRetrievalConfig({ SEMANTIC_RETRIEVAL: 'magic' })).toThrow(
      /must be unset, 1\/local, local-model, or gateway/,
    );
  });

  it('configures the local ONNX model at 384 dimensions without a gateway', () => {
    const config = loadSemanticRetrievalConfig({
      SEMANTIC_RETRIEVAL: 'local-model',
      SEMANTIC_MODEL_CACHE_DIR: '/tmp/models',
    });
    expect(config).toMatchObject({
      provider: 'local-model',
      model: 'Xenova/all-MiniLM-L6-v2',
      dimensions: 384,
      cacheDir: '/tmp/models',
    });
    expect(() => createRetrievalEmbedder(config!, undefined)).not.toThrow();
  });

  it('local hashing is deterministic and 1536-dimensional', async () => {
    const config = loadSemanticRetrievalConfig({ SEMANTIC_RETRIEVAL: 'local' });
    expect(config).toMatchObject({ provider: 'local', dimensions: 1536, timeoutMs: 5000 });
    const embedder = createRetrievalEmbedder(config!, undefined);
    const first = await embedder.embed('same text');
    const second = await embedder.embed('same text');
    expect(first).toHaveLength(1536);
    expect(first).toEqual(second);
  });

  it('gateway mode requires a gateway and uses its embedding route', async () => {
    const config = loadSemanticRetrievalConfig({
      SEMANTIC_RETRIEVAL: 'gateway',
      SEMANTIC_EMBED_MODEL: 'custom-embed',
    });
    expect(config).toMatchObject({ provider: 'gateway', model: 'custom-embed' });
    expect(() => createRetrievalEmbedder(config!, undefined)).toThrow(/requires MODEL_\*/);
    let calls = 0;
    const embedder = createRetrievalEmbedder(
      config!,
      gateways(() => {
        calls += 1;
        return Promise.resolve(new Array<number>(1536).fill(0.5));
      }),
    );
    expect(await embedder.embed('x')).toHaveLength(1536);
    expect(calls).toBe(1);
  });
});
