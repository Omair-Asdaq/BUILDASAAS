import { SearchAnalytics } from './analytics.js';
import { ArticleStore, type Article } from './documents.js';
import { tagFacets, type Facet } from './facets.js';
import { snippet } from './highlight.js';
import { InvertedIndex } from './inverted-index.js';
import { assertWindow, pageInfo, type PageInfo } from './paginate.js';
import { markedTerms, parseQuery, positiveTerms, type Query } from './query.js';
import { byScore, scoreArticle } from './ranking.js';
import { suggestTerm } from './suggest.js';

export interface SearchResult {
  readonly id: string;
  readonly title: string;
  readonly score: number;
  readonly snippet: string;
}

export interface SearchPage {
  readonly query: Query;
  readonly total: number;
  readonly results: readonly SearchResult[];
  readonly page: PageInfo;
  /** Tag counts over every result, not only this page. */
  readonly facets: readonly Facet[];
  /** The query with each unknown word replaced by the closest known one, or `null` when there is none. */
  readonly didYouMean: string | null;
}

export interface SearchOptions {
  readonly offset?: number;
  readonly limit?: number;
}

export class SearchEngine {
  readonly articles = new ArticleStore();
  readonly index = new InvertedIndex();
  readonly analytics = new SearchAnalytics();

  put(article: Article): void {
    const stored = this.articles.put(article);
    this.index.add(stored);
  }

  remove(id: string): boolean {
    this.index.remove(id);
    return this.articles.remove(id);
  }

  search(text: string, options: SearchOptions = {}): SearchPage {
    const offset = options.offset ?? 0;
    const limit = options.limit ?? 10;
    assertWindow(offset, limit);
    const query = parseQuery(text);
    const matches = this.matching(query);
    const positive = positiveTerms(query);
    const scored = matches
      .map((article) => ({ article, id: article.id, score: scoreArticle(this.index, article.id, positive) }))
      .sort(byScore);
    const marked = new Set(markedTerms(query));
    this.analytics.record(text, scored.length);
    return {
      query,
      total: scored.length,
      results: scored.slice(offset, offset + limit).map(({ article, score }) => ({
        id: article.id,
        title: article.title,
        score,
        snippet: snippet(article.body, marked, 5, query.phrases),
      })),
      page: pageInfo(scored.length, offset, limit),
      facets: tagFacets(scored.map(({ article }) => article)),
      didYouMean: this.didYouMean(text, markedTerms(query)),
    };
  }

  /** The articles that satisfy every condition of the query. */
  private matching(query: Query): Article[] {
    const positive = positiveTerms(query);
    const candidates =
      positive.length > 0
        ? new Set(positive.flatMap((term) => this.index.articlesWith(term)))
        : query.tags.length > 0
          ? new Set(this.articles.all().map((article) => article.id))
          : new Set<string>();
    const results: Article[] = [];
    for (const id of candidates) {
      const article = this.articles.get(id);
      if (
        article !== undefined &&
        query.required.every((term) => this.index.has(term, id)) &&
        !query.excluded.some((term) => this.index.has(term, id)) &&
        query.phrases.every((phrase) => this.index.hasPhrase(phrase, id)) &&
        !query.excludedPhrases.some((phrase) => this.index.hasPhrase(phrase, id)) &&
        query.tags.every((tag) => article.tags.includes(tag))
      ) {
        results.push(article);
      }
    }
    return results;
  }

  private didYouMean(text: string, terms: readonly string[]): string | null {
    const corrections = new Map<string, string>();
    for (const term of terms) {
      const suggestion = suggestTerm(this.index, term);
      if (suggestion !== null) {
        corrections.set(term, suggestion);
      }
    }
    if (corrections.size === 0) {
      return null;
    }
    return text
      .split(/(\s+)/)
      .map((word) => corrections.get(word.toLowerCase()) ?? word)
      .join('');
  }
}
