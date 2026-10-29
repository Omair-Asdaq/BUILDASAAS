import { Accruals } from './accruals/accruals.js';
import { FixedAssetRegister } from './assets/fixed-assets.js';
import { AuditLog } from './audit/audit-log.js';
import type { AuditEvent } from './audit/audit-log.js';
import type { Account, AccountInput } from './accounts/account.js';
import { ChartOfAccounts } from './accounts/chart.js';
import { BalanceCalculator } from './balances/balances.js';
import type { AccountBalance } from './balances/balances.js';
import { trialBalance } from './balances/trial-balance.js';
import type { TrialBalance } from './balances/trial-balance.js';
import { PeriodClose } from './close/period-close.js';
import type { CloseResult } from './close/period-close.js';
import type { IsoDate, PeriodId } from './dates.js';
import type { Entity, EntityInput } from './entities/entity.js';
import { EntityRegistry } from './entities/registry.js';
import { ensure } from './errors.js';
import { RateTable } from './fx/rates.js';
import type { Rate } from './fx/rates.js';
import { IdSequence } from './ids.js';
import { journalFromCsv } from './import/csv.js';
import type { EntryInput, JournalEntry } from './journal/entry.js';
import { Journal } from './journal/journal.js';
import { PostingService } from './journal/posting.js';
import { ScheduledReversals } from './journal/scheduled-reversals.js';
import { PaymentRuns } from './payables/payment-run.js';
import { PeriodCalendar } from './periods/calendar.js';
import type { PeriodStatus } from './periods/period.js';
import { BankReconciliation } from './reconcile/bank.js';
import type { ReconciliationReport, Statement } from './reconcile/bank.js';
import { balanceSheet } from './reports/balance-sheet.js';
import type { BalanceSheet } from './reports/balance-sheet.js';
import { incomeStatement } from './reports/income-statement.js';
import type { IncomeStatement } from './reports/income-statement.js';

export interface LedgerOptions {
  /** The retained earnings account's code: `'3200'` when not given. */
  retainedEarningsAccount?: string;
  /** The unrealised FX gains and losses account's code: `'7900'` when not given. */
  fxAccount?: string;
}

/** The ledger as one object: every operation the group's accountants use, wired to one set of books. */
export class LedgerService {
  readonly entities = new EntityRegistry();
  readonly chart = new ChartOfAccounts();
  readonly journal = new Journal();
  readonly calendar = new PeriodCalendar();
  readonly rates = new RateTable();
  readonly audit = new AuditLog();
  readonly ids = new IdSequence();
  readonly balances: BalanceCalculator;
  readonly posting: PostingService;
  readonly reversals: ScheduledReversals;
  readonly closer: PeriodClose;
  readonly bank: BankReconciliation;
  readonly accruals: Accruals;
  readonly assets: FixedAssetRegister;
  readonly payments: PaymentRuns;

  constructor(options: LedgerOptions = {}) {
    this.balances = new BalanceCalculator(this.entities, this.chart, this.journal);
    this.posting = new PostingService({
      entities: this.entities,
      chart: this.chart,
      journal: this.journal,
      calendar: this.calendar,
      rates: this.rates,
      ids: this.ids,
      audit: this.audit,
    });
    this.reversals = new ScheduledReversals({ calendar: this.calendar, journal: this.journal, posting: this.posting });
    this.closer = new PeriodClose({
      entities: this.entities,
      chart: this.chart,
      calendar: this.calendar,
      balances: this.balances,
      posting: this.posting,
      audit: this.audit,
      rates: this.rates,
      reversals: this.reversals,
      retainedEarnings: options.retainedEarningsAccount ?? '3200',
      fxAccount: options.fxAccount ?? '7900',
    });
    this.bank = new BankReconciliation(this.chart, this.journal, this.balances);
    this.accruals = new Accruals({
      entities: this.entities,
      chart: this.chart,
      calendar: this.calendar,
      journal: this.journal,
      posting: this.posting,
      reversals: this.reversals,
    });
    this.assets = new FixedAssetRegister(this.entities, this.chart, this.posting);
    this.payments = new PaymentRuns(this.entities, this.chart, this.posting);
  }

  addEntity(input: EntityInput): Entity {
    const entity = this.entities.add(input);
    this.audit.record('entity.added', entity.id, { functionalCurrency: entity.functionalCurrency });
    return entity;
  }

  addAccount(entityId: string, input: AccountInput): Account {
    const entity = this.entities.get(entityId);
    const account = this.chart.add(entity.id, entity.functionalCurrency, input);
    this.audit.record('account.added', entity.id, { code: account.code, currency: account.currency });
    return account;
  }

  /** Closes an account whose balance is zero in its own currency and in the functional currency. */
  closeAccount(entityId: string, code: string): Account {
    const balance = this.balances.balance(entityId, code);
    ensure(
      balance.amount.amount === 0 && balance.functional.amount === 0,
      'account_not_empty',
      `account ${code} still has a balance`,
    );
    const account = this.chart.close(entityId, code);
    this.audit.record('account.closed', entityId, { code });
    return account;
  }

  setRate(base: string, quote: string, date: IsoDate, rate: string): Rate {
    return this.rates.set(base, quote, date, rate);
  }

  /** Opens a period, then posts the reversals (accruals, FX revaluations) that were waiting for it. */
  openPeriod(entityId: string, period: PeriodId): void {
    this.entities.get(entityId);
    this.calendar.open(entityId, period);
    this.audit.record('period.opened', entityId, { period });
    this.reversals.postPending(entityId, period);
  }

  closePeriod(entityId: string, period: PeriodId): CloseResult {
    return this.closer.close(entityId, period);
  }

  reopenPeriod(entityId: string, period: PeriodId): void {
    this.closer.reopen(entityId, period);
  }

  lockPeriod(entityId: string, period: PeriodId): void {
    this.entities.get(entityId);
    this.calendar.lock(entityId, period);
    this.audit.record('period.locked', entityId, { period });
  }

  periodStatus(entityId: string, period: PeriodId): PeriodStatus | 'absent' {
    return this.calendar.status(entityId, period);
  }

  post(input: EntryInput): JournalEntry {
    return this.posting.post(input);
  }

  reverse(entryId: string, date?: IsoDate): JournalEntry {
    const reversal = this.posting.reverse(entryId, date);
    this.audit.record('entry.reversed', reversal.entityId, { entryId, reversal: reversal.id });
    return reversal;
  }

  entry(id: string): JournalEntry {
    return this.journal.get(id);
  }

  entries(entityId: string): JournalEntry[] {
    this.entities.get(entityId);
    return this.journal.list(entityId);
  }

  balance(entityId: string, code: string, asOf?: IsoDate): AccountBalance {
    return this.balances.balance(entityId, code, asOf);
  }

  trialBalance(entityId: string, asOf: IsoDate): TrialBalance {
    return trialBalance(this.balances, this.entities.get(entityId), asOf);
  }

  incomeStatement(entityId: string, from: IsoDate, to: IsoDate): IncomeStatement {
    return incomeStatement(this.chart, this.journal, this.entities.get(entityId), from, to);
  }

  balanceSheet(entityId: string, asOf: IsoDate): BalanceSheet {
    return balanceSheet(this.chart, this.balances, this.entities.get(entityId), asOf);
  }

  reconcile(entityId: string, code: string, statement: Statement): ReconciliationReport {
    return this.bank.reconcile(entityId, code, statement);
  }

  /**
   * Imports a CSV journal all or nothing: every entry is checked before any is posted, and a reference used
   * twice in the file is refused like one already in the journal.
   */
  importCsv(entityId: string, text: string): JournalEntry[] {
    const entity = this.entities.get(entityId);
    const inputs = journalFromCsv(text, {
      entityId,
      functionalCurrency: entity.functionalCurrency,
      currencyOf: (code) => this.chart.get(entityId, code).currency,
    });
    const seen = new Set<string>();
    for (const input of inputs) {
      ensure(!seen.has(input.reference ?? ''), 'duplicate_reference', `reference '${input.reference ?? ''}' appears twice`);
      seen.add(input.reference ?? '');
      this.posting.prepare(input, 'import');
    }
    const posted = inputs.map((input) => this.posting.post(input, 'import'));
    this.audit.record('journal.imported', entityId, { entries: posted.length });
    return posted;
  }

  events(filter: { entityId?: string; type?: string } = {}): AuditEvent[] {
    return this.audit.list(filter);
  }
}
