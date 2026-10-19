import { complete } from './complete.js';
import { DocumentStore } from './documents.js';
import type { SearchDocument } from './documents.js';
import { InvertedIndex } from './inverted-index.js';
import { QueryLog } from './query-log.js';
import { reindex } from './reindex.js';
import type { ReindexReport } from './reindex.js';
import { renderResults } from './render.js';
import { SearchEngine } from './search.js';
import type { SearchResult } from './search.js';
import { suggest } from './suggest.js';

/** Search, wired together. */
export function createSearch() {
  const store = new DocumentStore();
  const index = new InvertedIndex();
  const engine = new SearchEngine(store, index);
  const log = new QueryLog();
  return {
    store,
    index,
    engine,
    log,
    put: (document: SearchDocument): SearchDocument => engine.put(document),
    setSynonyms: (rules: readonly string[]): void => engine.setSynonyms(rules),
    /** Searches, and logs the search for the search team. */
    search: (text: string, viewerId: string | null = null, limit?: number): SearchResult[] => {
      const results = engine.search(text, viewerId, limit);
      log.record(text, results.length);
      return results;
    },
    suggest: (text: string, viewerId: string | null = null): string | null => suggest(text, viewerId, store, index),
    complete: (prefix: string, viewerId: string | null = null): string[] => complete(prefix, viewerId, store),
    reindex: (): ReindexReport => reindex(store, index),
    render: (text: string, viewerId: string | null = null): string => renderResults(engine.search(text, viewerId)),
  };
}

export type Search = ReturnType<typeof createSearch>;
