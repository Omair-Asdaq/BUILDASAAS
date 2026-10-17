import { CATEGORIES, type AuditRecord, type Category } from './events.js';
import { isExpired, type RetentionPolicies } from './retention.js';
import type { RecordStore } from './store.js';

export interface SweepReport {
  readonly at: number;
  readonly deleted: number;
  /** The records deleted per category, for the categories with any. */
  readonly byCategory: Partial<Record<Category, number>>;
  /** Expired records kept because an active legal hold matches them. */
  readonly held: number;
  /** For each hold, how many of the held records it matches. */
  readonly heldBy: Readonly<Record<string, number>>;
}

/** Deletes every expired record that no active hold matches; `holdsOf` names the holds matching a record. */
export function sweep(
  store: RecordStore,
  policies: RetentionPolicies,
  now: number,
  holdsOf: (record: AuditRecord) => readonly string[] = () => [],
): SweepReport {
  const byCategory: Partial<Record<Category, number>> = {};
  const heldBy: Record<string, number> = {};
  const deleted: string[] = [];
  let held = 0;
  for (const record of store.all()) {
    if (!isExpired(record, policies, now)) {
      continue;
    }
    const holds = holdsOf(record);
    if (holds.length > 0) {
      held += 1;
      for (const hold of holds) {
        heldBy[hold] = (heldBy[hold] ?? 0) + 1;
      }
      continue;
    }
    deleted.push(record.id);
    byCategory[record.category] = (byCategory[record.category] ?? 0) + 1;
  }
  store.delete(deleted);
  return { at: now, deleted: deleted.length, byCategory, held, heldBy };
}

/** `swept 3 records (auth 2, billing 1)`, or `swept nothing`; then `; held 2 (litigation-acme 2)` when any was held. */
export function describeSweep(report: SweepReport): string {
  const counts = CATEGORIES.filter((category) => report.byCategory[category] !== undefined).map(
    (category) => `${category} ${String(report.byCategory[category])}`,
  );
  const swept =
    report.deleted === 0
      ? 'swept nothing'
      : `swept ${String(report.deleted)} record${report.deleted === 1 ? '' : 's'} (${counts.join(', ')})`;
  if (report.held === 0) {
    return swept;
  }
  const holds = Object.keys(report.heldBy)
    .sort()
    .map((hold) => `${hold} ${String(report.heldBy[hold])}`);
  return `${swept}; held ${String(report.held)} (${holds.join(', ')})`;
}
