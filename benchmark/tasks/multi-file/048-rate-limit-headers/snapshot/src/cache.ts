import type { Response } from './http.js';

interface Entry {
  readonly response: Response;
  readonly expiresAt: number;
}

/** Cached responses per account and path; an entry is fresh until its `expiresAt`. */
export class ResponseCache {
  private readonly entries = new Map<string, Entry>();

  static keyFor(accountId: string, path: string): string {
    return `${accountId} ${path}`;
  }

  get(key: string, now: number): Response | null {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return null;
    }
    if (now >= entry.expiresAt) {
      this.entries.delete(key);
      return null;
    }
    return entry.response;
  }

  set(key: string, response: Response, ttlMs: number, now: number): void {
    this.entries.set(key, { response, expiresAt: now + ttlMs });
  }

  /** Drops every entry of one account, as after a write that would make them stale. */
  purgeAccount(accountId: string): number {
    let purged = 0;
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(`${accountId} `)) {
        this.entries.delete(key);
        purged += 1;
      }
    }
    return purged;
  }

  get size(): number {
    return this.entries.size;
  }
}
