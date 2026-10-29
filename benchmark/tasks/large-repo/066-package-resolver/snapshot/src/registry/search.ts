import type { Registry } from './registry.js';

export interface SearchHit {
  readonly name: string;
  readonly latest: string | null;
  readonly score: number;
}

/**
 * Package names containing every word of the query (any case): the exact name scores 3, a name starting
 * with the query 2, the rest 1; best first, then by name.
 */
export function search(registry: Registry, query: string, limit = 20): SearchHit[] {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== '');
  if (words.length === 0) {
    return [];
  }
  const whole = words.join(' ');
  return registry
    .names()
    .filter((name) => words.every((word) => name.includes(word)))
    .map((name) => ({
      name,
      latest: registry.latest(name)?.version ?? null,
      score: name === whole ? 3 : name.startsWith(whole) || name.replace(/^@[^/]+\//, '').startsWith(whole) ? 2 : 1,
    }))
    .sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, limit);
}
