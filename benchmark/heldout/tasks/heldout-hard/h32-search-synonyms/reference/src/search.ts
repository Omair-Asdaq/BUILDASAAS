import type { DocumentStore, SearchDocument } from './documents.js';
import { snippetOf } from './highlight.js';
import type { InvertedIndex } from './inverted-index.js';
import { parseQuery } from './query.js';
import { SYNONYM_WEIGHT, byRank, matchScore, rarity } from './ranking.js';
import { parseSynonyms } from './synonyms.js';
import type { Expansions } from './synonyms.js';

export interface SearchResult {
  id: string;
  title: string;
  score: number;
  /** Some of the body around the first match, as HTML: escaped, matched words in `<mark>` (SECURITY.md, rule 1). */
  snippet: string;
}

const LIMIT_MAX = 50;

interface Match {
  score: number;
  /** The terms of the document that matched: the query's words, and their synonyms. */
  terms: Set<string>;
}

/** The search engine: documents in, ranked results out, only ever what the searcher may read (SECURITY.md, rule 2). */
export class SearchEngine {
  private expansions: Expansions = new Map();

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

  /** Replaces the synonym rules; a rule that cannot be read refuses them all, and the old ones stay. */
  setSynonyms(rules: readonly string[]): void {
    this.expansions = parseSynonyms(rules);
  }

  /**
   * The documents with every word of the query, each matched by itself or a synonym (README, "Synonyms"), by rank:
   * a synonym's matches score half of the word's own.
   */
  search(text: string, viewerId: string | null, limit = 10): SearchResult[] {
    const query = parseQuery(text);
    if (query.include.length === 0) {
      return [];
    }
    const documents = this.index.size();
    let matches: Map<string, Match> | null = null;
    for (const word of query.include) {
      const group = [word, ...(this.expansions.get(word) ?? [])];
      const next = new Map<string, Match>();
      for (const term of group) {
        const postings = this.index.postingsOf(term);
        const termRarity = rarity(postings.size, documents);
        const weight = term === word ? 1 : SYNONYM_WEIGHT;
        for (const [id, counts] of postings) {
          const before = matches === null ? { score: 0, terms: new Set<string>() } : matches.get(id);
          if (before === undefined) {
            continue;
          }
          const match = next.get(id) ?? { score: before.score, terms: new Set(before.terms) };
          match.score += weight * matchScore(counts, termRarity);
          match.terms.add(term);
          next.set(id, match);
        }
      }
      matches = next;
    }
    const excluded = new Set(query.exclude.flatMap((term) => [...this.index.postingsOf(term).keys()]));
    const results: SearchResult[] = [];
    for (const [id, match] of matches ?? new Map<string, Match>()) {
      const document = this.store.get(id);
      if (!excluded.has(id) && this.store.canRead(document, viewerId)) {
        results.push({ id, title: document.title, score: match.score, snippet: snippetOf(document.body, match.terms) });
      }
    }
    return results.sort(byRank).slice(0, Math.min(Math.max(limit, 1), LIMIT_MAX));
  }

  /** How many documents a query finds for a searcher, past any limit. */
  count(text: string, viewerId: string | null): number {
    return this.search(text, viewerId, LIMIT_MAX).length;
  }
}
