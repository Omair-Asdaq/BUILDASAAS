import { homedir } from 'node:os';
import { join } from 'node:path';

import { env, pipeline } from '@huggingface/transformers';
import type { RetrievalEmbedder } from '@buildasaas/memory';

export const LOCAL_EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';
export const LOCAL_EMBEDDING_DIMS = 384;

type FeatureExtractor = (
  texts: string[],
  options: { pooling: 'mean'; normalize: true },
) => Promise<{ data: Float32Array | number[]; dims: number[] }>;

export interface LocalEmbedderOptions {
  model?: string;
  cacheDir?: string;
}

/**
 * A real sentence-transformer running in-process through ONNX. It is the semantic route available
 * when no provider serves embeddings. The model is downloaded once into `cacheDir` (never the repo)
 * and loaded lazily; `MemoryGovernor` bounds the first call with its embed timeout.
 */
export class LocalModelEmbedder implements RetrievalEmbedder {
  readonly model: string;
  readonly dimensions = LOCAL_EMBEDDING_DIMS;
  private extractor: Promise<FeatureExtractor> | undefined;

  constructor(options: LocalEmbedderOptions = {}) {
    this.model = options.model ?? LOCAL_EMBEDDING_MODEL;
    env.cacheDir = options.cacheDir ?? join(homedir(), '.cache', 'buildasaas', 'models');
    env.allowRemoteModels = true;
    env.allowLocalModels = true;
  }

  private load(): Promise<FeatureExtractor> {
    if (this.extractor === undefined) {
      this.extractor = pipeline('feature-extraction', this.model, { dtype: 'q8' }).then(
        (loaded) => loaded as unknown as FeatureExtractor,
      );
    }
    return this.extractor;
  }

  async embed(text: string): Promise<number[]> {
    const extractor = await this.load();
    const output = await extractor([text], { pooling: 'mean', normalize: true });
    if (output.data.length !== this.dimensions) {
      throw new Error(
        `local embedding returned ${String(output.data.length)} values, expected ${String(this.dimensions)}`,
      );
    }
    return Array.from(output.data as Float32Array);
  }
}
