/** One search as the search team sees it: the words and how many results, never who searched. */
export interface LoggedQuery {
  text: string;
  results: number;
}

/** The searches shoppers make, so the search team sees what they look for and what finds nothing. */
export class QueryLog {
  private readonly entries: LoggedQuery[] = [];

  record(text: string, results: number): void {
    const normal = text.trim().toLowerCase().replace(/\s+/g, ' ');
    if (normal !== '') {
      this.entries.push({ text: normal, results });
    }
  }

  /** The most frequent searches, most first, then alphabetical. */
  top(limit = 10): { text: string; times: number }[] {
    const times = new Map<string, number>();
    for (const entry of this.entries) {
      times.set(entry.text, (times.get(entry.text) ?? 0) + 1);
    }
    return [...times]
      .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
      .slice(0, limit)
      .map(([text, count]) => ({ text, times: count }));
  }

  /** The searches that found nothing, each once, alphabetical: where a synonym might help. */
  unanswered(): string[] {
    return [...new Set(this.entries.filter((entry) => entry.results === 0).map((entry) => entry.text))].sort();
  }
}
