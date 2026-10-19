import type { SearchDocument } from './documents.js';
import { tokenize } from './tokenize.js';

/** How often a term is in a document's title and body. */
export interface Counts {
  title: number;
  body: number;
}

/** Which documents have each term, and how often in each field. */
export class InvertedIndex {
  private readonly postings = new Map<string, Map<string, Counts>>();
  private readonly termsByDocument = new Map<string, Set<string>>();

  add(document: SearchDocument): void {
    this.remove(document.id);
    const terms = new Set<string>();
    for (const [field, text] of [
      ['title', document.title],
      ['body', document.body],
    ] as const) {
      for (const token of tokenize(text)) {
        const documents = this.postings.get(token.term) ?? new Map<string, Counts>();
        const counts = documents.get(document.id) ?? { title: 0, body: 0 };
        counts[field] += 1;
        documents.set(document.id, counts);
        this.postings.set(token.term, documents);
        terms.add(token.term);
      }
    }
    this.termsByDocument.set(document.id, terms);
  }

  remove(documentId: string): void {
    for (const term of this.termsByDocument.get(documentId) ?? []) {
      const documents = this.postings.get(term);
      documents?.delete(documentId);
      if (documents?.size === 0) {
        this.postings.delete(term);
      }
    }
    this.termsByDocument.delete(documentId);
  }

  /** The documents that have a term, with how often. */
  postingsOf(term: string): Map<string, Counts> {
    return new Map([...(this.postings.get(term) ?? new Map<string, Counts>())].map(([id, counts]) => [id, { ...counts }]));
  }

  /** The terms of one document. */
  termsOf(documentId: string): string[] {
    return [...(this.termsByDocument.get(documentId) ?? [])].sort();
  }

  /** How many documents have a term. */
  documentFrequency(term: string): number {
    return this.postings.get(term)?.size ?? 0;
  }

  /** Every indexed document's id. */
  documentIds(): string[] {
    return [...this.termsByDocument.keys()].sort();
  }

  /** How many documents are indexed. */
  size(): number {
    return this.termsByDocument.size;
  }

  /** Every term, in order. */
  vocabulary(): string[] {
    return [...this.postings.keys()].sort();
  }
}
