export interface Article {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  /** Lowercase tag names. */
  readonly tags: readonly string[];
}

export class ArticleStore {
  private readonly articles = new Map<string, Article>();

  /** Adds an article, or replaces the one with the same id. */
  put(article: Article): Article {
    if (article.id.trim() === '') {
      throw new Error('an article needs an id');
    }
    const stored = { ...article, tags: [...new Set(article.tags.map((tag) => tag.trim().toLowerCase()))].sort() };
    this.articles.set(article.id, stored);
    return stored;
  }

  get(id: string): Article | undefined {
    return this.articles.get(id);
  }

  has(id: string): boolean {
    return this.articles.has(id);
  }

  remove(id: string): boolean {
    return this.articles.delete(id);
  }

  /** Every article, sorted by id. */
  all(): Article[] {
    return [...this.articles.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  get size(): number {
    return this.articles.size;
  }
}
