import type { AuditLog } from '../audit/audit-log.js';
import type { ChartOfAccounts } from '../accounts/chart.js';
import { parseDate, periodOf } from '../dates.js';
import type { IsoDate } from '../dates.js';
import type { EntityRegistry } from '../entities/registry.js';
import { LedgerError, ensure } from '../errors.js';
import { convert } from '../fx/convert.js';
import type { RateTable } from '../fx/rates.js';
import type { IdSequence } from '../ids.js';
import { money } from '../money.js';
import type { PeriodCalendar } from '../periods/calendar.js';
import { assertBalanced, sideOf, swapSides } from './entry.js';
import type { EntryInput, EntryKind, JournalEntry, JournalLine } from './entry.js';
import type { Journal } from './journal.js';

export interface PostingDeps {
  entities: EntityRegistry;
  chart: ChartOfAccounts;
  journal: Journal;
  calendar: PeriodCalendar;
  rates: RateTable;
  ids: IdSequence;
  audit: AuditLog;
}

/** An entry checked and priced, not yet posted. */
export interface PreparedEntry {
  readonly entityId: string;
  readonly date: IsoDate;
  readonly memo: string;
  readonly reference: string | null;
  readonly kind: EntryKind;
  readonly lines: readonly JournalLine[];
  readonly reverses: string | null;
}

/**
 * The only way an entry reaches the journal. Every entry is checked the same way: its entity and accounts
 * exist, its date falls in an open period, its lines balance in the functional currency.
 */
export class PostingService {
  private seq = 0;

  constructor(private readonly deps: PostingDeps) {}

  /** Checks a caller's entry and prices every line in the functional currency, without posting it. */
  prepare(input: EntryInput, kind: EntryKind = 'standard'): PreparedEntry {
    const { entities, chart, rates, journal } = this.deps;
    const entity = entities.get(input.entityId);
    const date = parseDate(input.date);
    this.deps.calendar.assertOpen(entity.id, date);
    const reference = input.reference?.trim() || null;
    if (reference !== null) {
      ensure(
        journal.byReference(entity.id, reference) === undefined,
        'duplicate_reference',
        `reference '${reference}' is already used in ${entity.id}`,
      );
    }
    ensure(input.lines.length >= 2, 'empty_entry', 'an entry needs at least two lines');
    const lines: JournalLine[] = input.lines.map((lineInput) => {
      const account = chart.get(entity.id, lineInput.account);
      ensure(!account.closed, 'account_closed', `account ${account.code} is closed`);
      const { side, amount } = sideOf(lineInput);
      const lineAmount = money(amount, account.currency);
      let functional;
      if (account.currency === entity.functionalCurrency) {
        ensure(
          lineInput.functional === undefined || lineInput.functional === amount,
          'invalid_line',
          `a line on ${account.code} is already in the functional currency`,
        );
        functional = lineAmount;
      } else if (lineInput.functional !== undefined) {
        ensure(
          Number.isSafeInteger(lineInput.functional) && lineInput.functional > 0,
          'invalid_line',
          `the functional value of a line on ${account.code} must be a positive whole number`,
        );
        functional = money(lineInput.functional, entity.functionalCurrency);
      } else {
        const rate = rates.require(account.currency, entity.functionalCurrency, date);
        functional = convert(lineAmount, entity.functionalCurrency, rate.micros);
      }
      return { account: account.code, side, amount: lineAmount, functional, memo: lineInput.memo ?? null };
    });
    assertBalanced(lines, 'the entry');
    return { entityId: entity.id, date, memo: input.memo ?? '', reference, kind, lines, reverses: null };
  }

  /** Posts a caller's entry. */
  post(input: EntryInput, kind: EntryKind = 'standard'): JournalEntry {
    return this.commit(this.prepare(input, kind));
  }

  /**
   * Posts lines the ledger computed itself (closing and reversal entries). They are checked as a caller's
   * would be, except that a line may carry no amount in its account's currency, as long as it carries a
   * functional value: closing a foreign-currency income account moves its functional balance too.
   */
  postPrepared(entry: PreparedEntry): JournalEntry {
    const { entities, chart } = this.deps;
    const entity = entities.get(entry.entityId);
    this.deps.calendar.assertOpen(entity.id, entry.date);
    for (const line of entry.lines) {
      const account = chart.get(entity.id, line.account);
      ensure(line.amount.currency === account.currency, 'currency_mismatch', `line on ${account.code} is not in ${account.currency}`);
      ensure(
        line.functional.currency === entity.functionalCurrency,
        'currency_mismatch',
        `line on ${account.code} is not valued in ${entity.functionalCurrency}`,
      );
      ensure(line.amount.amount >= 0 && line.functional.amount >= 0, 'invalid_line', `line on ${account.code} is negative`);
      ensure(line.amount.amount > 0 || line.functional.amount > 0, 'invalid_line', `line on ${account.code} moves nothing`);
    }
    assertBalanced(entry.lines, `the ${entry.kind} entry`);
    return this.commit(entry);
  }

  private commit(entry: PreparedEntry): JournalEntry {
    this.seq += 1;
    const posted: JournalEntry = {
      id: this.deps.ids.next('je'),
      entityId: entry.entityId,
      date: entry.date,
      period: periodOf(entry.date),
      memo: entry.memo,
      reference: entry.reference,
      kind: entry.kind,
      lines: entry.lines,
      reverses: entry.reverses,
      reversedBy: null,
      seq: this.seq,
    };
    this.deps.journal.add(posted);
    this.deps.audit.record('entry.posted', posted.entityId, { entryId: posted.id, kind: posted.kind });
    return posted;
  }

  /**
   * Posts the same lines on the opposite sides, dated `date` (the original's date when not given), and links
   * the two entries. An entry is reversed at most once.
   */
  reverse(entryId: string, date?: IsoDate, memo?: string): JournalEntry {
    const original = this.deps.journal.get(entryId);
    if (original.reversedBy !== null) {
      throw new LedgerError('already_reversed', `entry ${entryId} was already reversed by ${original.reversedBy}`);
    }
    const reversal = this.postPrepared({
      entityId: original.entityId,
      date: date ?? original.date,
      memo: memo ?? `Reversal of ${original.id}`,
      reference: null,
      kind: 'reversal',
      lines: swapSides(original.lines),
      reverses: original.id,
    });
    this.deps.journal.markReversed(original.id, reversal.id);
    return reversal;
  }
}
