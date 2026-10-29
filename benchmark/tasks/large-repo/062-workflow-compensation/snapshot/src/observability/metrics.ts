/** Counters and timings, by name. */
export class Metrics {
  private readonly counters = new Map<string, number>();

  increment(name: string, by = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  get(name: string): number {
    return this.counters.get(name) ?? 0;
  }

  /** Records one duration as `<name>.count` and `<name>.total_ms`. */
  timing(name: string, ms: number): void {
    this.increment(`${name}.count`);
    this.increment(`${name}.total_ms`, ms);
  }

  snapshot(): Record<string, number> {
    return Object.fromEntries([...this.counters.entries()].sort(([a], [b]) => a.localeCompare(b)));
  }

  reset(): void {
    this.counters.clear();
  }
}
