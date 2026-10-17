/** Counters for the operations dashboard. */
export class Metrics {
  private readonly byStatus = new Map<number, number>();
  private readonly limited = new Map<string, number>();
  private cacheHits = 0;

  count(status: number): void {
    this.byStatus.set(status, (this.byStatus.get(status) ?? 0) + 1);
  }

  rateLimited(accountId: string): void {
    this.limited.set(accountId, (this.limited.get(accountId) ?? 0) + 1);
  }

  cacheHit(): void {
    this.cacheHits += 1;
  }

  snapshot(): { byStatus: Record<string, number>; rateLimited: Record<string, number>; cacheHits: number } {
    const byStatus: Record<string, number> = {};
    for (const [status, count] of [...this.byStatus.entries()].sort(([a], [b]) => a - b)) {
      byStatus[String(status)] = count;
    }
    const rateLimited: Record<string, number> = {};
    for (const [accountId, count] of [...this.limited.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
      rateLimited[accountId] = count;
    }
    return { byStatus, rateLimited, cacheHits: this.cacheHits };
  }
}
