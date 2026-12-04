import { homedir } from 'node:os';
import { join } from 'node:path';

import type { RetrievalEmbedder } from '@buildasaas/memory';

export const LOCAL_EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';
export const LOCAL_EMBEDDING_DIMS = 384;

type FeatureExtractor = (
  texts: string[],
  options: { pooling: 'mean'; normalize: true },
) => Promise<{ data: Float32Array | number[]; dims: number[] }>;

/** The slice of `@huggingface/transformers` this module uses. */
interface TransformersRuntime {
  env: { cacheDir: string; allowRemoteModels: boolean; allowLocalModels: boolean };
  pipeline: (
    task: 'feature-extraction',
    model: string,
    options: { dtype: 'q8' },
  ) => Promise<unknown>;
}

/**
 * The transformers runtime, imported on first use rather than at module load.
 *
 * It is a static import of `onnxruntime-node`, which ships a glibc build only: requiring it on a musl
 * image (`node:22-alpine`, the worker's own container) fails at dlopen with "Error loading shared
 * library ld-linux-x86-64.so.2". An eager import made that a *boot* failure for the whole worker, so
 * the semantic embedding route — one optional subsystem — decided whether the process started at all.
 * Deferring it keeps the route available where the runtime can load, and confines the failure to a
 * worker configured with `SEMANTIC_RETRIEVAL=local-model` on an image that cannot run it.
 */
async function loadTransformers(): Promise<TransformersRuntime> {
  const loaded = (await import('@huggingface/transformers')) as unknown as TransformersRuntime;
  return loaded;
}

export interface LocalEmbedderOptions {
  model?: string;
  cacheDir?: string;
}

/**
 * A real sentence-transformer running in-process through ONNX. It is the semantic route available
 * when no provider serves embeddings. The model is downloaded once into `cacheDir` (never the repo)
 * and loaded lazily; `MemoryGovernor` bounds the first call with its embed timeout.
 *
 * The cache directory is resolved here rather than written into the runtime's global `env` at
 * construction, because the runtime is no longer loaded at construction: it is imported on the first
 * `embed` call (see {@link loadTransformers}), so a worker that never asks for an embedding never
 * loads ONNX at all.
 */
export class LocalModelEmbedder implements RetrievalEmbedder {
  readonly model: string;
  readonly dimensions = LOCAL_EMBEDDING_DIMS;
  private readonly cacheDir: string;
  private extractor: Promise<FeatureExtractor> | undefined;

  constructor(options: LocalEmbedderOptions = {}) {
    this.model = options.model ?? LOCAL_EMBEDDING_MODEL;
    this.cacheDir = options.cacheDir ?? join(homedir(), '.cache', 'buildasaas', 'models');
  }

  private load(): Promise<FeatureExtractor> {
    if (this.extractor === undefined) {
      this.extractor = loadTransformers()
        .then((runtime) => {
          runtime.env.cacheDir = this.cacheDir;
          runtime.env.allowRemoteModels = true;
          runtime.env.allowLocalModels = true;
          return runtime.pipeline('feature-extraction', this.model, { dtype: 'q8' });
        })
        .then((loaded) => loaded as FeatureExtractor);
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
