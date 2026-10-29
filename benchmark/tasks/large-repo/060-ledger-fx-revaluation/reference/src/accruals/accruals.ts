import type { ChartOfAccounts } from '../accounts/chart.js';
import { lastDay, parsePeriod } from '../dates.js';
import type { PeriodId } from '../dates.js';
import type { EntityRegistry } from '../entities/registry.js';
import { ensure } from '../errors.js';
import type { JournalEntry } from '../journal/entry.js';
import type { Journal } from '../journal/journal.js';
import type { PostingService } from '../journal/posting.js';
import type { ScheduledReversals } from '../journal/scheduled-reversals.js';
import { money } from '../money.js';
import type { PeriodCalendar } from '../periods/calendar.js';

export interface AccrualInput {
  entityId: string;
  period: PeriodId;
  /** The expense being recognised. */
  expenseAccount: string;
  /** Where the obligation sits until the invoice arrives: accrued expenses, usually `2100`. */
  accruedAccount: string;
  /** Functional minor units. */
  amount: number;
  memo: string;
}

export interface AccrualDeps {
  entities: EntityRegistry;
  chart: ChartOfAccounts;
  calendar: PeriodCalendar;
  journal: Journal;
  posting: PostingService;
  reversals: ScheduledReversals;
}

/**
 * Month-end accruals that reverse themselves. An accrual is posted on the period's last day; its reversal
 * is scheduled for the first day of the next period (`ScheduledReversals`). The invoice, when it arrives,
 * is then booked as usual.
 */
export class Accruals {
  constructor(private readonly deps: AccrualDeps) {}

  accrue(input: AccrualInput): JournalEntry {
    const { entities, chart, posting, reversals } = this.deps;
    const entity = entities.get(input.entityId);
    const period = parsePeriod(input.period);
    const expense = chart.get(entity.id, input.expenseAccount);
    const accrued = chart.get(entity.id, input.accruedAccount);
    ensure(expense.type === 'expense', 'invalid_account', `account ${expense.code} is not an expense account`);
    ensure(accrued.type === 'liability', 'invalid_account', `account ${accrued.code} is not a liability account`);
    ensure(
      expense.currency === entity.functionalCurrency && accrued.currency === entity.functionalCurrency,
      'currency_mismatch',
      'accruals are booked in the functional currency',
    );
    ensure(Number.isSafeInteger(input.amount) && input.amount > 0, 'invalid_amount', 'an accrual needs a positive amount');
    const value = money(input.amount, entity.functionalCurrency);
    const entry = posting.postPrepared({
      entityId: entity.id,
      date: lastDay(period),
      memo: input.memo,
      reference: null,
      kind: 'accrual',
      lines: [
        { account: expense.code, side: 'debit', amount: value, functional: value, memo: input.memo },
        { account: accrued.code, side: 'credit', amount: value, functional: value, memo: input.memo },
      ],
      reverses: null,
    });
    reversals.schedule(entry, 'accrual-reversal', `Reversal of accrual ${entry.id}`);
    return entry;
  }

  /** The accrual entries whose reversal waits for `period`. */
  pendingFor(entityId: string, period: PeriodId): string[] {
    return this.deps.reversals.pendingFor(entityId, period, 'accrual-reversal');
  }

  reversalOf(entryId: string): string | null {
    return this.deps.reversals.reversalOf(entryId);
  }
}
