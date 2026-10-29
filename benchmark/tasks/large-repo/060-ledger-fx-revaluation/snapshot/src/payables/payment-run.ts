import type { ChartOfAccounts } from '../accounts/chart.js';
import { parseDate } from '../dates.js';
import type { IsoDate } from '../dates.js';
import type { EntityRegistry } from '../entities/registry.js';
import { LedgerError, ensure } from '../errors.js';
import type { JournalEntry, JournalLine } from '../journal/entry.js';
import type { PostingService } from '../journal/posting.js';
import { money } from '../money.js';

export interface Bill {
  readonly id: string;
  readonly entityId: string;
  readonly supplier: string;
  /** In the payables account's currency. */
  readonly amount: number;
  readonly due: IsoDate;
  paidBy: string | null;
}

export interface PaymentRunInput {
  entityId: string;
  date: IsoDate;
  /** Every unpaid bill due on or before this day is paid. */
  dueBy: IsoDate;
  bankAccount: string;
  payablesAccount: string;
}

/**
 * Supplier bills and the runs that pay them: one entry per run, one payables line per bill and one bank
 * line for the total. The bank and the payables account must be in the same currency, the functional one.
 */
export class PaymentRuns {
  private readonly bills = new Map<string, Bill>();

  constructor(
    private readonly entities: EntityRegistry,
    private readonly chart: ChartOfAccounts,
    private readonly posting: PostingService,
  ) {}

  addBill(input: Omit<Bill, 'paidBy'>): Bill {
    this.entities.get(input.entityId);
    ensure(!this.bills.has(input.id), 'duplicate_reference', `bill ${input.id} already exists`);
    ensure(Number.isSafeInteger(input.amount) && input.amount > 0, 'invalid_amount', 'a bill needs a positive amount');
    parseDate(input.due);
    const bill: Bill = { ...input, paidBy: null };
    this.bills.set(bill.id, bill);
    return bill;
  }

  unpaid(entityId: string): Bill[] {
    return [...this.bills.values()]
      .filter((bill) => bill.entityId === entityId && bill.paidBy === null)
      .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.id.localeCompare(b.id)));
  }

  run(input: PaymentRunInput): JournalEntry | null {
    const entity = this.entities.get(input.entityId);
    const bank = this.chart.get(entity.id, input.bankAccount);
    const payables = this.chart.get(entity.id, input.payablesAccount);
    if (bank.currency !== entity.functionalCurrency || payables.currency !== entity.functionalCurrency) {
      throw new LedgerError('currency_mismatch', 'payment runs pay functional-currency bills from a functional-currency bank');
    }
    const due = this.unpaid(entity.id).filter((bill) => bill.due <= parseDate(input.dueBy));
    if (due.length === 0) {
      return null;
    }
    const lines: JournalLine[] = due.map((bill) => {
      const value = money(bill.amount, entity.functionalCurrency);
      return { account: payables.code, side: 'debit', amount: value, functional: value, memo: `${bill.supplier} ${bill.id}` };
    });
    const total = money(due.reduce((sum, bill) => sum + bill.amount, 0), entity.functionalCurrency);
    lines.push({ account: bank.code, side: 'credit', amount: total, functional: total, memo: 'Payment run' });
    const entry = this.posting.postPrepared({
      entityId: entity.id,
      date: parseDate(input.date),
      memo: `Payment run ${input.date}`,
      reference: null,
      kind: 'standard',
      lines,
      reverses: null,
    });
    for (const bill of due) {
      bill.paidBy = entry.id;
    }
    return entry;
  }
}
