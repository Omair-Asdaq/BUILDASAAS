import type { Decision } from '../engine/decision.js';
import type { PolicyChange } from '../store/policy.js';

export type AuditEntry =
  | {
      readonly seq: number;
      readonly at: number;
      readonly kind: 'decision';
      readonly principal: string;
      readonly action: string;
      readonly resource: string;
      readonly allowed: boolean;
      readonly reason: Decision['reason'];
      readonly bindingId?: string;
      readonly denyId?: string;
    }
  | { readonly seq: number; readonly at: number; readonly kind: 'change'; readonly change: PolicyChange };

/** An entry before the log numbers it. */
type Unnumbered<T> = T extends unknown ? Omit<T, 'seq'> : never;

export interface AuditFilter {
  readonly kind?: AuditEntry['kind'];
  readonly principal?: string;
  readonly resource?: string;
  readonly allowed?: boolean;
  readonly since?: number;
}

/** Every decision and every policy change, in order. Kept in memory up to `limit` entries. */
export class AuditLog {
  private readonly items: AuditEntry[] = [];
  private seq = 0;

  constructor(private readonly limit = 100_000) {}

  private push(entry: Unnumbered<AuditEntry>): AuditEntry {
    this.seq += 1;
    const stored = { ...entry, seq: this.seq } as AuditEntry;
    this.items.push(stored);
    if (this.items.length > this.limit) {
      this.items.shift();
    }
    return stored;
  }

  decision(at: number, principal: string, action: string, resource: string, decision: Decision): AuditEntry {
    return this.push({
      at,
      kind: 'decision',
      principal,
      action,
      resource,
      allowed: decision.allowed,
      reason: decision.reason,
      ...(decision.bindingId === undefined ? {} : { bindingId: decision.bindingId }),
      ...(decision.denyId === undefined ? {} : { denyId: decision.denyId }),
    });
  }

  change(at: number, change: PolicyChange): AuditEntry {
    return this.push({ at, kind: 'change', change });
  }

  entries(filter: AuditFilter = {}): AuditEntry[] {
    return this.items.filter((entry) => {
      if (filter.kind !== undefined && entry.kind !== filter.kind) {
        return false;
      }
      if (filter.since !== undefined && entry.at < filter.since) {
        return false;
      }
      if (entry.kind === 'decision') {
        return (
          (filter.principal === undefined || entry.principal === filter.principal) &&
          (filter.resource === undefined || entry.resource === filter.resource) &&
          (filter.allowed === undefined || entry.allowed === filter.allowed)
        );
      }
      return filter.principal === undefined && filter.resource === undefined && filter.allowed === undefined;
    });
  }

  /** The log as JSON lines, for shipping elsewhere. */
  toLines(filter: AuditFilter = {}): string {
    return this.entries(filter)
      .map((entry) => JSON.stringify(entry))
      .join('\n');
  }

  get size(): number {
    return this.items.length;
  }
}
