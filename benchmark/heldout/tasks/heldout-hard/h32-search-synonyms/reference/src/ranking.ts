import type { Counts } from './inverted-index.js';

/** A match in a title counts twice what a match in a body does (README, "Ranking"). */
export const TITLE_WEIGHT = 2;

/** A match on a synonym scores half of a match on the query's own word (README, "Synonyms"). */
export const SYNONYM_WEIGHT = 0.5;

/** How rare a term is: `ln(1 + documents / documents with the term)`. */
export function rarity(documentFrequency: number, documents: number): number {
  return documentFrequency === 0 ? 0 : Math.log(1 + documents / documentFrequency);
}

/** What a term's matches in one document score. */
export function matchScore(counts: Counts, termRarity: number): number {
  return (TITLE_WEIGHT * counts.title + counts.body) * termRarity;
}

/** Results by score, highest first, then by title, then by id. */
export function byRank(a: { score: number; title: string; id: string }, b: { score: number; title: string; id: string }): number {
  return b.score - a.score || a.title.localeCompare(b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
