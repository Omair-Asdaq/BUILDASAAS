/** Sequential ids per prefix (`wf-1`, `wf-2`, …), restartable from the highest one already used. */
export class IdGenerator {
  private readonly counters = new Map<string, number>();

  next(prefix: string): string {
    const value = (this.counters.get(prefix) ?? 0) + 1;
    this.counters.set(prefix, value);
    return `${prefix}-${value}`;
  }

  /** Makes sure the next id of `prefix` is higher than every id in `used`. */
  seed(prefix: string, used: readonly string[]): void {
    let highest = this.counters.get(prefix) ?? 0;
    for (const id of used) {
      const match = new RegExp(`^${prefix}-(\\d+)$`).exec(id);
      if (match !== null) {
        highest = Math.max(highest, Number(match[1]));
      }
    }
    this.counters.set(prefix, highest);
  }
}
