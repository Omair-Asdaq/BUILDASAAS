import type { ChartOfAccounts } from '../accounts/chart.js';
import { daysBetween, parseDate } from '../dates.js';
import type { IsoDate } from '../dates.js';
import { ensure } from '../errors.js';
import { signedAmount } from '../journal/entry.js';
import type { Journal } from '../journal/journal.js';

export interface AgingBucket {
  readonly label: string;
  /** In the account's currency, positive in the account's normal direction. */
  readonly amount: number;
}

const BUCKETS: readonly { label: string; maxDays: number }[] = [
  { label: 'current', maxDays: 30 },
  { label: '31-60', maxDays: 60 },
  { label: '61-90', maxDays: 90 },
  { label: 'over 90', maxDays: Number.POSITIVE_INFINITY },
];

/**
 * A receivable or payable account's open balance by age, first in first out: payments settle the oldest
 * items first, and what is left is aged by the date it was posted.
 */
export function aging(chart: ChartOfAccounts, journal: Journal, entityId: string, code: string, asOf: IsoDate): AgingBucket[] {
  const account = chart.get(entityId, code);
  ensure(account.monetary && account.type !== 'equity', 'invalid_account', `account ${code} cannot be aged`);
  parseDate(asOf);
  const normal = account.type === 'asset' ? 1 : -1;
  const open: { date: IsoDate; amount: number }[] = [];
  let settled = 0;
  for (const { entry, line } of journal.linesFor(entityId, code, asOf)) {
    const value = signedAmount(line) * normal;
    if (value > 0) {
      open.push({ date: entry.date, amount: value });
    } else {
      settled += -value;
    }
  }
  for (const item of open) {
    const used = Math.min(item.amount, settled);
    item.amount -= used;
    settled -= used;
  }
  const buckets = BUCKETS.map((bucket) => ({ label: bucket.label, amount: 0 }));
  for (const item of open) {
    if (item.amount === 0) {
      continue;
    }
    const age = daysBetween(item.date, asOf);
    const index = BUCKETS.findIndex((bucket) => age <= bucket.maxDays);
    const bucket = buckets[index === -1 ? buckets.length - 1 : index];
    if (bucket !== undefined) {
      bucket.amount += item.amount;
    }
  }
  return buckets;
}
