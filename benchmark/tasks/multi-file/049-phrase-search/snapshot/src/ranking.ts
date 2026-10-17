import type { InvertedIndex } from './inverted-index.js';

/** A word in the title weighs this many times a word in the body. */
export const TITLE_WEIGHT = 2;
const K1 = 1.2;

/** How rare a term is: a term in every article is worth little. */
export function inverseFrequency(index: InvertedIndex, term: string): number {
  const frequency = index.documentFrequency(term);
  return frequency === 0 ? 0 : Math.log(1 + (index.size - frequency + 0.5) / (frequency + 0.5));
}

/** An article's score for some terms: per term, rarity times a saturating count of its weighted occurrences. */
export function scoreArticle(index: InvertedIndex, articleId: string, terms: readonly string[]): number {
  let score = 0;
  for (const term of new Set(terms)) {
    const counts = index.counts(term, articleId);
    const weighted = TITLE_WEIGHT * counts.title + counts.body;
    if (weighted === 0) {
      continue;
    }
    score += (inverseFrequency(index, term) * (weighted * (K1 + 1))) / (weighted + K1);
  }
  return score;
}

export interface Scored {
  readonly id: string;
  readonly score: number;
}

/** Highest score first, then by id. */
export function byScore(a: Scored, b: Scored): number {
  return b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
