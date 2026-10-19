/** Ids numbered per kind, in the order they are handed out: `prj-1`, `prj-2`, `task-1`. */
export class Ids {
  private readonly counters = new Map<string, number>();

  next(prefix: string): string {
    const next = (this.counters.get(prefix) ?? 0) + 1;
    this.counters.set(prefix, next);
    return `${prefix}-${String(next)}`;
  }
}
