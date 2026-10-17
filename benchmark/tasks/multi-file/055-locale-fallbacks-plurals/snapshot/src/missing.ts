export interface MissingEntry {
  readonly locale: string;
  readonly key: string;
  readonly count: number;
}

export interface FallbackEntry extends MissingEntry {
  /** The locale whose message was used. */
  readonly servedBy: string;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byCount<T extends MissingEntry>(a: T, b: T): number {
  return b.count - a.count || compare(a.locale, b.locale) || compare(a.key, b.key);
}

/** Counts lookups no locale could serve, and lookups another locale served. */
export class MissingReporter {
  private readonly missingCounts = new Map<string, MissingEntry>();
  private readonly fallbackCounts = new Map<string, FallbackEntry>();

  missing(locale: string, key: string): void {
    const id = `${locale} ${key}`;
    this.missingCounts.set(id, { locale, key, count: (this.missingCounts.get(id)?.count ?? 0) + 1 });
  }

  fallback(locale: string, key: string, servedBy: string): void {
    const id = `${locale} ${key} ${servedBy}`;
    this.fallbackCounts.set(id, { locale, key, servedBy, count: (this.fallbackCounts.get(id)?.count ?? 0) + 1 });
  }

  /** Most frequent first, then by locale and key. */
  missingReport(): MissingEntry[] {
    return [...this.missingCounts.values()].sort(byCount);
  }

  /** Most frequent first, then by locale, key and serving locale. */
  fallbackReport(): FallbackEntry[] {
    return [...this.fallbackCounts.values()].sort((a, b) => byCount(a, b) || compare(a.servedBy, b.servedBy));
  }

  clear(): void {
    this.missingCounts.clear();
    this.fallbackCounts.clear();
  }
}
