import { normalizeEmail } from './normalize.js';

/** Addresses that must never be imported again: unsubscribed, bounced, or erased on request. */
export class SuppressionList {
  private readonly entries = new Map<string, string>();

  add(email: string, reason: string): void {
    this.entries.set(normalizeEmail(email), reason);
  }

  remove(email: string): boolean {
    return this.entries.delete(normalizeEmail(email));
  }

  /** Why the address is suppressed, or `null` when it is not. */
  reasonFor(email: string): string | null {
    return this.entries.get(normalizeEmail(email)) ?? null;
  }

  get size(): number {
    return this.entries.size;
  }
}
