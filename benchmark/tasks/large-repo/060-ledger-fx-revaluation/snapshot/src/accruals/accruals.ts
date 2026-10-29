import type { ChartOfAccounts } from '../accounts/chart.js';
import { firstDay, lastDay, nextPeriod, parsePeriod } from '../dates.js';
import type { PeriodId } from '../dates.js';
import type { EntityRegistry } from '../entities/registry.js';
import { ensure } from '../errors.js';
import { swapSides } from '../journal/entry.js';
import type { JournalEntry } from '../journal/entry.js';
import type { Journal } from '../journal/journal.js';
import type { PostingService } from '../journal/posting.js';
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
}

function key(entityId: string, period: PeriodId): string {
  return `${entityId}|${period}`;
}

/**
 * Month-end accruals that reverse themselves. An accrual is posted on the period's last day; its reversal
 * is posted on the first day of the next period, at once when that period is open, otherwise when it is
 * opened (`postPending`). The invoice, when it arrives, is then booked as usual.
 */
export class Accruals {
  /** Accrual entries whose reversal waits for the period it belongs to: keyed by that period. */
  private readonly pending = new Map<string, string[]>();
  private readonly reversals = new Map<string, string>();

  constructor(private readonly deps: AccrualDeps) {}

  accrue(input: AccrualInput): JournalEntry {
    const { entities, chart, calendar, posting } = this.deps;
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
    const next = nextPeriod(period);
    if (calendar.isOpen(entity.id, next)) {
      this.reverse(entry);
    } else {
      const waiting = this.pending.get(key(entity.id, next)) ?? [];
      waiting.push(entry.id);
      this.pending.set(key(entity.id, next), waiting);
    }
    return entry;
  }

  /** Posts every reversal waiting for `period`; called when the period is opened. */
  postPending(entityId: string, period: PeriodId): JournalEntry[] {
    const waiting = this.pending.get(key(entityId, period)) ?? [];
    this.pending.delete(key(entityId, period));
    return waiting.map((id) => this.reverse(this.deps.journal.get(id)));
  }

  /** The accrual entries whose reversal waits for `period`. */
  pendingFor(entityId: string, period: PeriodId): string[] {
    return [...(this.pending.get(key(entityId, period)) ?? [])];
  }

  reversalOf(entryId: string): string | null {
    return this.reversals.get(entryId) ?? null;
  }

  private reverse(entry: JournalEntry): JournalEntry {
    const reversal = this.deps.posting.postPrepared({
      entityId: entry.entityId,
      date: firstDay(nextPeriod(entry.period)),
      memo: `Reversal of accrual ${entry.id}`,
      reference: null,
      kind: 'accrual-reversal',
      lines: swapSides(entry.lines),
      reverses: null,
    });
    this.reversals.set(entry.id, reversal.id);
    return reversal;
  }
}
