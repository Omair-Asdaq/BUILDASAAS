import { replay } from './account.js';
import type { BalanceRow } from './projections.js';
import type { EventStore } from './store.js';

export interface Mismatch {
  readonly accountId: string;
  /** What the account's stream says, replayed. */
  readonly expected: number;
  /** What the view says; null when the view has no row for the account. */
  readonly actual: number | null;
}

export interface Reconciliation {
  readonly accounts: number;
  readonly mismatches: Mismatch[];
  /** View rows for accounts with no stream. */
  readonly orphans: string[];
}

/**
 * Checks a balances view against the streams: every account's replayed balance must equal its row, and every
 * row must belong to a stream. Run by operations after an incident, before trusting the view again.
 */
export function reconcile(store: EventStore, rows: readonly BalanceRow[]): Reconciliation {
  const byId = new Map(rows.map((row) => [row.accountId, row]));
  const mismatches: Mismatch[] = [];
  const streams = store.streamIds().sort();
  for (const id of streams) {
    const state = replay(
      id,
      store.load(id).map((stored) => stored.event),
    );
    if (!state.exists) {
      continue;
    }
    const row = byId.get(id);
    if (row === undefined || row.balance !== state.balance) {
      mismatches.push({ accountId: id, expected: state.balance, actual: row?.balance ?? null });
    }
  }
  const known = new Set(streams);
  const orphans = rows.filter((row) => !known.has(row.accountId)).map((row) => row.accountId);
  return { accounts: streams.length, mismatches, orphans };
}

/** `3 accounts, 0 mismatches, 0 orphans` and one line per problem. */
export function describeReconciliation(result: Reconciliation): string {
  const lines = [
    `${String(result.accounts)} accounts, ${String(result.mismatches.length)} mismatches, ${String(result.orphans.length)} orphans`,
  ];
  for (const mismatch of result.mismatches) {
    lines.push(`  ${mismatch.accountId}: stream ${String(mismatch.expected)}, view ${mismatch.actual === null ? 'missing' : String(mismatch.actual)}`);
  }
  for (const orphan of result.orphans) {
    lines.push(`  ${orphan}: in the view, with no stream`);
  }
  return lines.join('\n');
}
