import type { Embedder } from './ports.js';

/** Deterministic bag-of-words hashing embedder: no external calls, reproducible vectors. */
export class HashingEmbedder implements Embedder {
  constructor(readonly dimensions = 64) {}

  embed(text: string): number[] {
    const vector = new Array<number>(this.dimensions).fill(0);
    for (const token of tokenize(text)) {
      const index = fnv1a(token) % this.dimensions;
      vector[index] = (vector[index] ?? 0) + 1;
    }
    return normalize(vector);
  }
}

export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

function fnv1a(token: string): number {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

export function normalize(vector: readonly number[]): number[] {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm === 0 ? [...vector] : vector.map((value) => value / norm);
}

/** Cosine similarity; inputs are L2-normalised so this is a dot product. */
export function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return dot;
}

/** Greedy clustering by cosine similarity to each cluster's first member. */
export function clusterByCosine(vectors: readonly number[][], threshold = 0.75): number[][] {
  const clusters: number[][] = [];
  vectors.forEach((vector, index) => {
    const target = clusters.find((cluster) => {
      const representative = vectors[cluster[0] ?? 0];
      return representative !== undefined && cosine(vector, representative) >= threshold;
    });
    if (target === undefined) {
      clusters.push([index]);
    } else {
      target.push(index);
    }
  });
  return clusters;
}

export function centroid(vectors: readonly number[][]): number[] {
  if (vectors.length === 0) {
    return [];
  }
  const dims = vectors[0]?.length ?? 0;
  const sum = new Array<number>(dims).fill(0);
  for (const vector of vectors) {
    for (let i = 0; i < dims; i += 1) {
      sum[i] = (sum[i] ?? 0) + (vector[i] ?? 0);
    }
  }
  return normalize(sum);
}

export function clamp(value: number): number {
  return Math.max(0, Math.min(1, value));
}
