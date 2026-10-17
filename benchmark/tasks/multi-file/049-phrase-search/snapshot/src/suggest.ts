import type { InvertedIndex } from './inverted-index.js';

/** The fewest single-letter insertions, deletions and substitutions that turn `a` into `b`. */
export function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution));
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/**
 * The indexed term closest to `term`, within `maxDistance` edits, or `null`. Ties go to the term in more
 * articles, then to the one that sorts first. Only terms of four letters or more are corrected.
 */
export function suggestTerm(index: InvertedIndex, term: string, maxDistance = 2): string | null {
  if (term.length < 4 || index.documentFrequency(term) > 0) {
    return null;
  }
  let best: { term: string; distance: number; frequency: number } | null = null;
  for (const candidate of index.vocabulary()) {
    const distance = editDistance(term, candidate);
    if (distance > maxDistance) {
      continue;
    }
    const frequency = index.documentFrequency(candidate);
    if (
      best === null ||
      distance < best.distance ||
      (distance === best.distance && (frequency > best.frequency || (frequency === best.frequency && candidate < best.term)))
    ) {
      best = { term: candidate, distance, frequency };
    }
  }
  return best?.term ?? null;
}
