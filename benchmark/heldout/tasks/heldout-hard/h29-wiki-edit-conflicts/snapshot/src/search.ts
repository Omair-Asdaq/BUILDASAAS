const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Pages by the words of their titles and bodies. */
export class SearchIndex {
  private readonly pagesByWord = new Map<string, Set<string>>();
  private readonly wordsByPage = new Map<string, Set<string>>();

  index(page: { id: string; title: string; body: string }): void {
    this.remove(page.id);
    const found = new Set(words(`${page.title} ${page.body}`));
    for (const word of found) {
      const pages = this.pagesByWord.get(word) ?? new Set<string>();
      pages.add(page.id);
      this.pagesByWord.set(word, pages);
    }
    this.wordsByPage.set(page.id, found);
  }

  remove(pageId: string): void {
    for (const word of this.wordsByPage.get(pageId) ?? []) {
      this.pagesByWord.get(word)?.delete(pageId);
    }
    this.wordsByPage.delete(pageId);
  }

  /** The pages that have every word of the query, by id. */
  query(text: string): string[] {
    const wanted = words(text);
    if (wanted.length === 0) {
      return [];
    }
    const [first, ...rest] = wanted.map((word) => this.pagesByWord.get(word) ?? new Set<string>());
    return [...(first ?? [])].filter((id) => rest.every((pages) => pages.has(id))).sort();
  }
}
