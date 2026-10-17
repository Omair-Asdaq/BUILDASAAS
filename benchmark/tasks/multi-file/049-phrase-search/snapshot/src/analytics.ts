export interface QueryCount {
  readonly text: string;
  readonly searches: number;
}

/** What people search for, for the content team: the most frequent queries, and the ones that found nothing. */
export class SearchAnalytics {
  private readonly records: { text: string; total: number }[] = [];
  private readonly limit: number;

  /** Keeps the most recent `limit` searches. */
  constructor(limit = 10_000) {
    this.limit = limit;
  }

  record(text: string, total: number): void {
    const normalized = text.trim().replace(/\s+/g, ' ').toLowerCase();
    if (normalized === '') {
      return;
    }
    this.records.push({ text: normalized, total });
    if (this.records.length > this.limit) {
      this.records.shift();
    }
  }

  /** The most frequent queries: most first, then alphabetically. */
  topQueries(count = 10): QueryCount[] {
    return this.ranked(this.records, count);
  }

  /** The queries that found nothing: most frequent first. */
  zeroResults(count = 10): QueryCount[] {
    return this.ranked(
      this.records.filter((record) => record.total === 0),
      count,
    );
  }

  get size(): number {
    return this.records.length;
  }

  private ranked(records: readonly { text: string }[], count: number): QueryCount[] {
    const searches = new Map<string, number>();
    for (const record of records) {
      searches.set(record.text, (searches.get(record.text) ?? 0) + 1);
    }
    return [...searches.entries()]
      .map(([text, total]) => ({ text, searches: total }))
      .sort((a, b) => b.searches - a.searches || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0))
      .slice(0, count);
  }
}
