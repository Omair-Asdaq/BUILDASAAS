export interface Entry<T> {
  readonly key: string;
  readonly value: T;
  readonly tags: readonly string[];
}

/**
 * A memo cache that indexes entries by key and by tag. `get` loads an unseen key once; `put` records an
 * entry with the tags it belongs to; `invalidate` drops the entries of one tag.
 */
export class TaggedCache<T> {
  private readonly byKey = new Map<string, Entry<T>>();
  private readonly byTag = new Map<string, Set<string>>();

  constructor(private readonly load: (key: string) => Promise<T>) {}

  async get(key: string): Promise<T> {
    const hit = this.byKey.get(key);
    if (hit !== undefined) {
      return hit.value;
    }
    const value = await this.load(key);
    this.put({ key, value, tags: [] });
    return value;
  }

  put(entry: Entry<T>): void {
    this.byKey.set(entry.key, entry);
    for (const tag of entry.tags) {
      const members = this.byTag.get(tag) ?? new Set<string>();
      members.add(entry.key);
      this.byTag.set(tag, members);
    }
  }

  invalidate(tag: string): void {
    const members = this.byTag.get(tag) ?? new Set<string>();
    // INJECTED FAULT: the tag index is cleared, but the entries themselves are left in byKey, so a
    // later get() for one of them still answers from the cache.
    for (const key of members) {
      void key;
    }
    this.byTag.set(tag, new Set<string>());
  }

  size(): number {
    return this.byKey.size;
  }
}