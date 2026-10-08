import type { RawDoc, ResearchRecord, WebFetchResult } from './types.js';

/** Fetches a URL as text. Injected so collection is testable without the network. */
export interface WebFetcher {
  fetch(url: string): Promise<WebFetchResult>;
}

/** Text → vector. Injected so problem mining is testable and provider-independent. */
export interface Embedder {
  readonly dimensions: number;
  embed(text: string): number[];
}

/** Raw doc → structured records (Phase 1.4). */
export interface Extractor {
  extract(doc: RawDoc): ResearchRecord[];
}

/** Injectable delay so retry/backoff tests run instantly. */
export type Sleep = (ms: number) => Promise<void>;
