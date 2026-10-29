import type { Attributes } from '../attributes.js';
import { LruMap } from '../util/lru.js';
import type { Decision } from './decision.js';

/**
 * Decisions by `principal|action|resource|context`, each tagged with the policy version it was made at: an
 * entry made at another version is never returned.
 */
export class DecisionCache {
  private readonly entries: LruMap<string, { version: number; decision: Decision }>;
  hits = 0;
  misses = 0;

  constructor(capacity = 10_000) {
    this.entries = new LruMap(capacity);
  }

  /** The context is part of the key, its attributes in name order, so each context has its own decisions. */
  static key(principal: string, action: string, resource: string, context: Attributes = {}): string {
    const names = Object.keys(context).sort();
    return `${principal}|${action}|${resource}|${JSON.stringify(names.map((name) => [name, context[name]]))}`;
  }

  get(key: string, version: number): Decision | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined || entry.version !== version) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    return entry.decision;
  }

  set(key: string, version: number, decision: Decision): void {
    this.entries.set(key, { version, decision });
  }

  clear(): void {
    this.entries.clear();
    this.hits = 0;
    this.misses = 0;
  }

  get size(): number {
    return this.entries.size;
  }
}
