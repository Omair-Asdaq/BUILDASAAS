import type { PackageVersion, Registry } from '../registry/registry.js';

export interface Clock {
  now(): number;
}

interface Entry {
  readonly at: number;
  readonly versions: PackageVersion[];
}

/**
 * Version lists kept in front of a registry: an entry is fresh for `ttl` clock units, the least recently
 * used entries go first once there are more than `capacity`.
 */
export class MetadataCache {
  private readonly entries = new Map<string, Entry>();
  private hitCount = 0;
  private missCount = 0;

  constructor(
    private readonly registry: Registry,
    private readonly ttl: number,
    private readonly clock: Clock,
    private readonly capacity = 500,
  ) {}

  versions(name: string): PackageVersion[] {
    const now = this.clock.now();
    const entry = this.entries.get(name);
    if (entry !== undefined && now - entry.at < this.ttl) {
      this.hitCount += 1;
      this.entries.delete(name);
      this.entries.set(name, entry);
      return entry.versions;
    }
    this.missCount += 1;
    const versions = this.registry.versions(name);
    this.entries.delete(name);
    this.entries.set(name, { at: now, versions });
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
    return versions;
  }

  invalidate(name?: string): void {
    if (name === undefined) {
      this.entries.clear();
    } else {
      this.entries.delete(name);
    }
  }

  stats(): { hits: number; misses: number; size: number } {
    return { hits: this.hitCount, misses: this.missCount, size: this.entries.size };
  }
}
