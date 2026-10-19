/** Counters, read by the operations dashboard. */
export class Metrics {
  private readonly counts = new Map<string, number>();

  increment(name: string, by = 1): void {
    this.counts.set(name, (this.counts.get(name) ?? 0) + by);
  }

  count(name: string): number {
    return this.counts.get(name) ?? 0;
  }

  /** Every counter, by name. */
  snapshot(): Record<string, number> {
    return Object.fromEntries([...this.counts].sort(([a], [b]) => (a < b ? -1 : 1)));
  }
}
