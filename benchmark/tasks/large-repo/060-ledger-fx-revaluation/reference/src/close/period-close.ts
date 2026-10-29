import type { AuditLog } from '../audit/audit-log.js';
import type { ChartOfAccounts } from '../accounts/chart.js';
import type { BalanceCalculator } from '../balances/balances.js';
import { trialBalance } from '../balances/trial-balance.js';
import { firstDay, isYearEnd, lastDay, nextPeriod, yearOf } from '../dates.js';
import type { PeriodId } from '../dates.js';
import type { Entity } from '../entities/entity.js';
import type { EntityRegistry } from '../entities/registry.js';
import { ensure } from '../errors.js';
import { planRevaluation, revaluationEntry } from '../fx/revaluation.js';
import type { RateTable } from '../fx/rates.js';
import type { JournalEntry, JournalLine } from '../journal/entry.js';
import type { PostingService, PreparedEntry } from '../journal/posting.js';
import type { ScheduledReversals } from '../journal/scheduled-reversals.js';
import { money } from '../money.js';
import type { PeriodCalendar } from '../periods/calendar.js';

export interface PeriodCloseDeps {
  entities: EntityRegistry;
  chart: ChartOfAccounts;
  calendar: PeriodCalendar;
  balances: BalanceCalculator;
  posting: PostingService;
  audit: AuditLog;
  rates: RateTable;
  reversals: ScheduledReversals;
  /** The retained earnings account's code. */
  retainedEarnings: string;
  /** The unrealised FX gains and losses account's code. */
  fxAccount: string;
}

export interface CloseResult {
  readonly entityId: string;
  readonly period: PeriodId;
  /** The year-end closing entry, for a December period with income or expense. */
  readonly closingEntry: string | null;
}

function key(entityId: string, period: PeriodId): string {
  return `${entityId}|${period}`;
}

/**
 * Closing and reopening periods. A close checks the order rules, the trial balance, the closing rates and
 * the accounts it will post to first, posts what it posts, and only then marks the period closed, so a
 * refused close leaves the books as they were.
 */
export class PeriodClose {
  private readonly closingEntries = new Map<string, string>();
  private readonly revaluations = new Map<string, string>();

  constructor(private readonly deps: PeriodCloseDeps) {}

  close(entityId: string, period: PeriodId): CloseResult {
    const { entities, chart, calendar, balances, posting, audit, rates, reversals } = this.deps;
    const entity = entities.get(entityId);
    calendar.assertCanClose(entityId, period);
    const tb = trialBalance(balances, entity, lastDay(period));
    ensure(tb.balanced, 'trial_balance_unbalanced', `${entityId} ${period} does not balance`);

    // Everything that can refuse the close is decided before anything is posted.
    const plan = planRevaluation(chart, balances, rates, entity, period);
    const fx = plan.accounts.length > 0 ? chart.get(entityId, this.deps.fxAccount) : null;
    if (isYearEnd(period)) {
      chart.get(entityId, this.deps.retainedEarnings);
    }

    let revaluation: JournalEntry | null = null;
    const prepared = fx === null ? null : revaluationEntry(plan, entity, fx);
    if (prepared !== null) {
      revaluation = posting.postPrepared(prepared);
      this.revaluations.set(key(entityId, period), revaluation.id);
    }

    // The revaluation is posted first, so a year-end close carries its gain or loss into retained earnings.
    let closingEntry: string | null = null;
    if (isYearEnd(period)) {
      const closing = this.closingEntry(entity, period);
      if (closing !== null) {
        closingEntry = posting.postPrepared(closing).id;
        this.closingEntries.set(key(entityId, period), closingEntry);
      }
    }
    calendar.close(entityId, period);
    if (revaluation !== null) {
      reversals.schedule(revaluation, 'revaluation-reversal', `Reversal of FX revaluation ${period}`);
      audit.record('period.revalued', entityId, { period, accounts: plan.accounts.length, net: plan.net });
    }
    audit.record('period.closed', entityId, { period, closingEntry });
    return { entityId, period, closingEntry };
  }

  /** Moves every income and expense balance of the year into retained earnings, dated the year's last day. */
  private closingEntry(entity: Entity, period: PeriodId): PreparedEntry | null {
    const { chart, balances } = this.deps;
    const retained = chart.get(entity.id, this.deps.retainedEarnings);
    const asOf = lastDay(period);
    const lines: JournalLine[] = [];
    let removed = 0;
    for (const account of chart.list(entity.id)) {
      if (account.type !== 'income' && account.type !== 'expense') {
        continue;
      }
      const balance = balances.balance(entity.id, account.code, asOf);
      if (balance.amount.amount === 0 && balance.functional.amount === 0) {
        continue;
      }
      const direction = balance.functional.amount !== 0 ? balance.functional.amount : balance.amount.amount;
      lines.push({
        account: account.code,
        side: direction > 0 ? 'credit' : 'debit',
        amount: money(Math.abs(balance.amount.amount), account.currency),
        functional: money(Math.abs(balance.functional.amount), entity.functionalCurrency),
        memo: 'Year-end close',
      });
      removed += balance.functional.amount;
    }
    if (lines.length === 0) {
      return null;
    }
    if (removed !== 0) {
      lines.push({
        account: retained.code,
        side: removed > 0 ? 'debit' : 'credit',
        amount: money(Math.abs(removed), retained.currency),
        functional: money(Math.abs(removed), entity.functionalCurrency),
        memo: 'Year-end close',
      });
    }
    return {
      entityId: entity.id,
      date: asOf,
      memo: `Year-end close ${yearOf(period)}`,
      reference: null,
      kind: 'closing',
      lines,
      reverses: null,
    };
  }

  /**
   * Reopens a closed period. A year-end close is undone by reversing its closing entry; a revaluation by
   * reversing it on the period's last day and, when its reversal was already posted, reversing that on the
   * first day of the next period. A reversal still waiting is dropped.
   */
  reopen(entityId: string, period: PeriodId): void {
    const { entities, calendar, posting, audit, reversals } = this.deps;
    entities.get(entityId);
    calendar.reopen(entityId, period);
    const closing = this.closingEntries.get(key(entityId, period));
    if (closing !== undefined) {
      posting.reverse(closing, lastDay(period), `Reopening ${period}`);
      this.closingEntries.delete(key(entityId, period));
    }
    const revaluation = this.revaluations.get(key(entityId, period));
    if (revaluation !== undefined) {
      posting.reverse(revaluation, lastDay(period), `Reopening ${period}`);
      const posted = reversals.cancel(revaluation);
      if (posted !== null) {
        posting.reverse(posted, firstDay(nextPeriod(period)), `Reopening ${period}`);
      }
      this.revaluations.delete(key(entityId, period));
    }
    audit.record('period.reopened', entityId, { period });
  }

  closingEntryOf(entityId: string, period: PeriodId): string | null {
    return this.closingEntries.get(key(entityId, period)) ?? null;
  }

  revaluationOf(entityId: string, period: PeriodId): string | null {
    return this.revaluations.get(key(entityId, period)) ?? null;
  }
}
