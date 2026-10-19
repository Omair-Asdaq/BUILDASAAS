import type { DocumentStore, SearchDocument } from './documents.js';
import type { InvertedIndex } from './inverted-index.js';
import { parseQuery } from './query.js';
import { byRank, matchScore, rarity } from './ranking.js';

export interface SearchResult {
  id: string;
  title: string;
  score: number;
}

const LIMIT_MAX = 50;

/** The search engine: documents in, ranked results out, only ever what the searcher may read (SECURITY.md, rule 2). */
export class SearchEngine {
  constructor(
    private readonly store: DocumentStore,
    private readonly index: InvertedIndex,
  ) {}

  put(document: SearchDocument): SearchDocument {
    const stored = this.store.put(document);
    this.index.add(stored);
    return stored;
  }

  remove(id: string): void {
    this.store.remove(id);
    this.index.remove(id);
  }

  /** The documents with every word of the query (README, "Matching"), by rank (README, "Ranking"). */
  search(text: string, viewerId: string | null, limit = 10): SearchResult[] {
    const query = parseQuery(text);
    if (query.include.length === 0) {
      return [];
    }
    const documents = this.index.size();
    let scores: Map<string, number> | null = null;
    for (const term of query.include) {
      const postings = this.index.postingsOf(term);
      const termRarity = rarity(postings.size, documents);
      const next = new Map<string, number>();
      for (const [id, counts] of postings) {
        if (scores === null || scores.has(id)) {
          next.set(id, (scores?.get(id) ?? 0) + matchScore(counts, termRarity));
        }
      }
      scores = next;
    }
    const excluded = new Set(query.exclude.flatMap((term) => [...this.index.postingsOf(term).keys()]));
    const results: SearchResult[] = [];
    for (const [id, score] of scores ?? new Map<string, number>()) {
      const document = this.store.get(id);
      if (!excluded.has(id) && this.store.canRead(document, viewerId)) {
        results.push({ id, title: document.title, score });
      }
    }
    return results.sort(byRank).slice(0, Math.min(Math.max(limit, 1), LIMIT_MAX));
  }

  /** How many documents a query finds for a searcher, past any limit. */
  count(text: string, viewerId: string | null): number {
    return this.search(text, viewerId, LIMIT_MAX).length;
  }
}
