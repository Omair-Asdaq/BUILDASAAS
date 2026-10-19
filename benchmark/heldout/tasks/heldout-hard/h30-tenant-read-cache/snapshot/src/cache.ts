interface Entry<V> {
  value: V;
  expiresAt: number;
}

/**
 * An in-memory cache whose entries live for `ttlMs`. The keys are the caller's; every key starts with the id of the
 * tenant it is kept for (SECURITY.md, rule 1).
 */
export class TtlCache<V> {
  private readonly entries = new Map<string, Entry<V>>();

  constructor(
    private readonly ttlMs: number,
    private readonly clock: () => Date,
  ) {}

  /** The value kept under a key, if it has not expired. */
  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.expiresAt <= this.clock().getTime()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: V): void {
    this.entries.set(key, { value, expiresAt: this.clock().getTime() + this.ttlMs });
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  /** Removes every entry whose key starts with `prefix` (everything kept for a tenant, say); how many. */
  deletePrefix(prefix: string): number {
    let removed = 0;
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  /** How many entries are kept, expired ones not yet removed included. */
  size(): number {
    return this.entries.size;
  }
}
