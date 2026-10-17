import { CATEGORIES, type Category } from './events.js';
import { isExpired, type RetentionPolicies } from './retention.js';
import type { RecordStore } from './store.js';

export interface SweepReport {
  readonly at: number;
  readonly deleted: number;
  /** The records deleted per category, for the categories with any. */
  readonly byCategory: Partial<Record<Category, number>>;
}

/** Deletes every expired record. */
export function sweep(store: RecordStore, policies: RetentionPolicies, now: number): SweepReport {
  const expired = store.all().filter((record) => isExpired(record, policies, now));
  const byCategory: Partial<Record<Category, number>> = {};
  for (const record of expired) {
    byCategory[record.category] = (byCategory[record.category] ?? 0) + 1;
  }
  store.delete(expired.map((record) => record.id));
  return { at: now, deleted: expired.length, byCategory };
}

/** `swept 3 records (auth 2, billing 1)`, or `swept nothing`. */
export function describeSweep(report: SweepReport): string {
  if (report.deleted === 0) {
    return 'swept nothing';
  }
  const counts = CATEGORIES.filter((category) => report.byCategory[category] !== undefined).map(
    (category) => `${category} ${String(report.byCategory[category])}`,
  );
  return `swept ${String(report.deleted)} record${report.deleted === 1 ? '' : 's'} (${counts.join(', ')})`;
}
