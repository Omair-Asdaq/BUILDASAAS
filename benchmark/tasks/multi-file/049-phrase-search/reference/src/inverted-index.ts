import type { Article } from './documents.js';
import { tokenize } from './tokenizer.js';

export type Field = 'title' | 'body';
export const FIELDS: readonly Field[] = ['title', 'body'];

export interface FieldCounts {
  readonly title: number;
  readonly body: number;
}

interface FieldPositions {
  readonly title: number[];
  readonly body: number[];
}

const NONE: FieldCounts = { title: 0, body: 0 };

/** For each term, the articles it occurs in and at which word positions, per field. */
export class InvertedIndex {
  private readonly postings = new Map<string, Map<string, FieldPositions>>();
  private readonly lengths = new Map<string, FieldCounts>();

  add(article: Article): void {
    this.remove(article.id);
    const positions = new Map<string, FieldPositions>();
    const length = { title: 0, body: 0 };
    for (const field of FIELDS) {
      for (const token of tokenize(article[field])) {
        const entry = positions.get(token.term) ?? { title: [], body: [] };
        entry[field].push(token.position);
        positions.set(token.term, entry);
        length[field] += 1;
      }
    }
    for (const [term, entry] of positions) {
      const postings = this.postings.get(term) ?? new Map<string, FieldPositions>();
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
    const entry = this.postings.get(term)?.get(articleId);
    return entry === undefined ? NONE : { title: entry.title.length, body: entry.body.length };
  }

  /** The word positions of a term in one field of an article, ascending. */
  positions(term: string, articleId: string, field: Field): readonly number[] {
    return this.postings.get(term)?.get(articleId)?.[field] ?? [];
  }

  /** Whether the terms occur one right after the other, in order, within one field of the article. */
  hasPhrase(terms: readonly string[], articleId: string): boolean {
    const [first, ...rest] = terms;
    if (first === undefined) {
      return true;
    }
    return FIELDS.some((field) =>
      this.positions(first, articleId, field).some((start) =>
        rest.every((term, offset) => this.positions(term, articleId, field).includes(start + offset + 1)),
      ),
    );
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
