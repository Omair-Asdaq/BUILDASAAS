import type { DocumentStore } from './documents.js';

const MAX_COMPLETIONS = 5;

/**
 * Titles that start with what the searcher has typed, case aside, from the documents they may read
 * (SECURITY.md, rule 2): shortest first, then alphabetical.
 */
export function complete(prefix: string, viewerId: string | null, store: DocumentStore): string[] {
  const typed = prefix.trim().toLowerCase();
  if (typed.length < 2) {
    return [];
  }
  const titles = new Set(
    store
      .all()
      .filter((document) => store.canRead(document, viewerId) && document.title.toLowerCase().startsWith(typed))
      .map((document) => document.title),
  );
  return [...titles].sort((a, b) => a.length - b.length || a.localeCompare(b)).slice(0, MAX_COMPLETIONS);
}
