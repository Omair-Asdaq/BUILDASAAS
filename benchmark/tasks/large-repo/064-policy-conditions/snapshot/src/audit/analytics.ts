import type { AuditEntry, AuditLog } from './log.js';

type DecisionEntry = Extract<AuditEntry, { kind: 'decision' }>;

export interface DecisionStats {
  readonly total: number;
  readonly allowed: number;
  readonly refused: number;
  readonly byReason: Readonly<Record<string, number>>;
  /** Users with the most refusals, most first (ties by id). */
  readonly mostRefused: readonly { principal: string; refusals: number }[];
  /** Bindings by how many checks they granted. */
  readonly grantsByBinding: Readonly<Record<string, number>>;
}

/** What the decisions in the log add up to, from `since` on. */
export function decisionStats(log: AuditLog, since = 0, top = 5): DecisionStats {
  const decisions = log.entries({ kind: 'decision', since }) as DecisionEntry[];
  const byReason: Record<string, number> = {};
  const refusals = new Map<string, number>();
  const grantsByBinding: Record<string, number> = {};
  for (const entry of decisions) {
    byReason[entry.reason] = (byReason[entry.reason] ?? 0) + 1;
    if (!entry.allowed) {
      refusals.set(entry.principal, (refusals.get(entry.principal) ?? 0) + 1);
    }
    if (entry.bindingId !== undefined) {
      grantsByBinding[entry.bindingId] = (grantsByBinding[entry.bindingId] ?? 0) + 1;
    }
  }
  const allowed = decisions.filter((entry) => entry.allowed).length;
  return {
    total: decisions.length,
    allowed,
    refused: decisions.length - allowed,
    byReason,
    mostRefused: [...refusals.entries()]
      .map(([principal, count]) => ({ principal, refusals: count }))
      .sort((a, b) => b.refusals - a.refusals || a.principal.localeCompare(b.principal))
      .slice(0, top),
    grantsByBinding,
  };
}

/** Bindings that granted nothing in the log since `since`: candidates for removal. */
export function idleBindings(log: AuditLog, bindingIds: readonly string[], since = 0): string[] {
  const used = new Set((log.entries({ kind: 'decision', since }) as DecisionEntry[]).flatMap((entry) => (entry.bindingId === undefined ? [] : [entry.bindingId])));
  return bindingIds.filter((id) => !used.has(id));
}
