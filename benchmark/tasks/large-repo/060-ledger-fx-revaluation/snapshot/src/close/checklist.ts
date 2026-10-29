import { parsePeriod } from '../dates.js';
import type { PeriodId } from '../dates.js';
import { LedgerError } from '../errors.js';

/** What the group's month-end procedure asks for before a period is closed. */
export const CHECKLIST_ITEMS = ['rates-loaded', 'bank-reconciled', 'accruals-posted', 'depreciation-run', 'reviewed'] as const;
export type ChecklistItem = (typeof CHECKLIST_ITEMS)[number];

export interface ChecklistState {
  readonly item: ChecklistItem;
  readonly done: boolean;
  readonly by: string | null;
}

/**
 * The month-end checklist, per entity and period. It is advice for people: closing a period does not
 * require it, and the close never consults it.
 */
export class CloseChecklist {
  private readonly done = new Map<string, Map<ChecklistItem, string>>();

  private key(entityId: string, period: PeriodId): string {
    return `${entityId}|${parsePeriod(period)}`;
  }

  complete(entityId: string, period: PeriodId, item: ChecklistItem, by: string): void {
    if (!CHECKLIST_ITEMS.includes(item)) {
      throw new LedgerError('invalid_period', `'${String(item)}' is not a checklist item`);
    }
    const key = this.key(entityId, period);
    const items = this.done.get(key) ?? new Map<ChecklistItem, string>();
    items.set(item, by);
    this.done.set(key, items);
  }

  undo(entityId: string, period: PeriodId, item: ChecklistItem): void {
    this.done.get(this.key(entityId, period))?.delete(item);
  }

  status(entityId: string, period: PeriodId): ChecklistState[] {
    const items = this.done.get(this.key(entityId, period));
    return CHECKLIST_ITEMS.map((item) => ({ item, done: items?.has(item) ?? false, by: items?.get(item) ?? null }));
  }

  isComplete(entityId: string, period: PeriodId): boolean {
    return this.status(entityId, period).every((state) => state.done);
  }

  /** The items still open, in the order the procedure lists them. */
  outstanding(entityId: string, period: PeriodId): ChecklistItem[] {
    return this.status(entityId, period)
      .filter((state) => !state.done)
      .map((state) => state.item);
  }
}
