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
    const previous = this.byKey.get(entry.key);
    if (previous !== undefined) {
      for (const tag of previous.tags) {
        const members = this.byTag.get(tag);
        if (members === undefined) {
          continue;
        }
        members.delete(entry.key);
        if (members.size === 0) {
          this.byTag.delete(tag);
        }
      }
    }

    this.byKey.set(entry.key, entry);
    for (const tag of entry.tags) {
      const members = this.byTag.get(tag) ?? new Set<string>();
      members.add(entry.key);
      this.byTag.set(tag, members);
    }
  }

  invalidate(tag: string): void {
    const members = this.byTag.get(tag);
    if (members !== undefined) {
      for (const key of [...members]) {
        const entry = this.byKey.get(key);
        if (entry === undefined) {
          continue;
        }

        this.byKey.delete(key);
        for (const entryTag of entry.tags) {
          const tagMembers = this.byTag.get(entryTag);
          if (tagMembers === undefined) {
            continue;
          }
          tagMembers.delete(key);
          if (tagMembers.size === 0) {
            this.byTag.delete(entryTag);
          }
        }
      }
    }

    this.byTag.delete(tag);
  }

  size(): number {
    return this.byKey.size;
  }
}
