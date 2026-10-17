import type { Article } from './documents.js';
import { tokenize } from './tokenizer.js';

export type Field = 'title' | 'body';
export const FIELDS: readonly Field[] = ['title', 'body'];

export interface FieldCounts {
  readonly title: number;
  readonly body: number;
}

const NONE: FieldCounts = { title: 0, body: 0 };

/** For each term, the articles it occurs in and how often, per field. */
export class InvertedIndex {
  private readonly postings = new Map<string, Map<string, FieldCounts>>();
  private readonly lengths = new Map<string, FieldCounts>();

  add(article: Article): void {
    this.remove(article.id);
    const counts = new Map<string, { title: number; body: number }>();
    const length = { title: 0, body: 0 };
    for (const field of FIELDS) {
      for (const token of tokenize(article[field])) {
        const entry = counts.get(token.term) ?? { title: 0, body: 0 };
        entry[field] += 1;
        counts.set(token.term, entry);
        length[field] += 1;
      }
    }
    for (const [term, entry] of counts) {
      const postings = this.postings.get(term) ?? new Map<string, FieldCounts>();
      postings.set(article.id, entry);
      this.postings.set(term, postings);
    }
    this.lengths.set(article.id, length);
  }

  remove(articleId: string): void {
    if (!this.lengths.delete(articleId)) {
      return;
    }
    for (const [term, postings] of this.postings) {
      postings.delete(articleId);
      if (postings.size === 0) {
        this.postings.delete(term);
      }
    }
  }

  /** The ids of the articles a term occurs in, sorted. */
  articlesWith(term: string): string[] {
    return [...(this.postings.get(term)?.keys() ?? [])].sort();
  }

  has(term: string, articleId: string): boolean {
    return this.postings.get(term)?.has(articleId) ?? false;
  }

  counts(term: string, articleId: string): FieldCounts {
    return this.postings.get(term)?.get(articleId) ?? NONE;
  }

  documentFrequency(term: string): number {
    return this.postings.get(term)?.size ?? 0;
  }

  /** Every term in the index. */
  vocabulary(): string[] {
    return [...this.postings.keys()];
  }

  get size(): number {
    return this.lengths.size;
  }
}
