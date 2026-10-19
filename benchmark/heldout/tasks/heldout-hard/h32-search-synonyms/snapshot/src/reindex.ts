import type { DocumentStore } from './documents.js';
import type { InvertedIndex } from './inverted-index.js';

export interface ReindexReport {
  documents: number;
  terms: number;
}

/**
 * Builds the index again from the stored documents: what the search team runs after a change to how text is split,
 * normalized or stemmed, so that every document is matched the new way. Entries for documents no longer stored go.
 */
export function reindex(store: DocumentStore, index: InvertedIndex): ReindexReport {
  const stored = store.all();
  const ids = new Set(stored.map((document) => document.id));
  for (const id of index.documentIds()) {
    if (!ids.has(id)) {
      index.remove(id);
    }
  }
  for (const document of stored) {
    index.add(document);
  }
  return { documents: index.size(), terms: index.vocabulary().length };
}
