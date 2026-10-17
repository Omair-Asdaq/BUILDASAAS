/** Sequential, deterministic ids: `je-1`, `je-2`, … per prefix. Tests and replays depend on the order. */
export class IdSequence {
  private readonly counters = new Map<string, number>();

  next(prefix: string): string {
    const value = (this.counters.get(prefix) ?? 0) + 1;
    this.counters.set(prefix, value);
    return `${prefix}-${value}`;
  }

  peek(prefix: string): number {
    return this.counters.get(prefix) ?? 0;
  }
}
