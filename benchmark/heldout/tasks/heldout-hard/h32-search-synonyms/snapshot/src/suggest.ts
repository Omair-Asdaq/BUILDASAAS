import type { DocumentStore } from './documents.js';
import { editDistance } from './distance.js';
import type { InvertedIndex } from './inverted-index.js';
import { parseQuery } from './query.js';

const MAX_EDITS = 2;

/**
 * "Did you mean": for a query word no readable document has, the closest term that one has — fewest edits, then the
 * most documents, then alphabetical. Only the searcher's readable documents lend words (SECURITY.md, rule 2), so a
 * suggestion never tells anyone what a private document says.
 */
export function suggest(text: string, viewerId: string | null, store: DocumentStore, index: InvertedIndex): string | null {
  const readable = store.all().filter((document) => store.canRead(document, viewerId));
  const vocabulary = new Map<string, number>();
  for (const document of readable) {
    for (const term of index.termsOf(document.id)) {
      vocabulary.set(term, (vocabulary.get(term) ?? 0) + 1);
    }
  }
  const words = parseQuery(text).include;
  if (words.length === 0 || words.every((word) => vocabulary.has(word))) {
    return null;
  }
  const fixed = words.map((word) => {
    if (vocabulary.has(word)) {
      return word;
    }
    let best: { term: string; edits: number; documents: number } | null = null;
    for (const [term, documents] of vocabulary) {
      const edits = editDistance(word, term, MAX_EDITS);
      if (
        edits <= MAX_EDITS &&
        (best === null ||
          edits < best.edits ||
          (edits === best.edits && (documents > best.documents || (documents === best.documents && term < best.term))))
      ) {
        best = { term, edits, documents };
      }
    }
    return best?.term ?? null;
  });
  return fixed.some((word) => word === null) ? null : fixed.join(' ');
}
