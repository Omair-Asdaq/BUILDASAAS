import type { Article } from './documents.js';

export interface Facet {
  readonly tag: string;
  readonly count: number;
}

/** How many of the articles carry each tag: most first, then by tag. */
export function tagFacets(articles: readonly Article[]): Facet[] {
  const counts = new Map<string, number>();
  for (const article of articles) {
    for (const tag of article.tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
}
