import { InvoiceService } from './invoices.js';
import type { Invoice } from './invoices.js';
import { UsageMeter } from './meter.js';
import { periodOf } from './periods.js';
import type { Period } from './periods.js';
import { PlanCatalog } from './plans.js';
import { SubscriptionBook } from './subscriptions.js';

/** Billing as the application uses it: one catalog, meter, subscription book and invoice service, on one clock. */
export class Billing {
  readonly catalog = new PlanCatalog();
  readonly meter = new UsageMeter();
  readonly subscriptions = new SubscriptionBook(this.catalog);
  readonly invoices: InvoiceService;

  constructor(private readonly clock: () => Date = () => new Date()) {
    this.invoices = new InvoiceService(this.catalog, this.meter, this.subscriptions, clock);
  }

  /** The period it is now. */
  currentPeriod(): Period {
    return periodOf(this.clock());
  }

  /** Opens the current period's draft for every subscribed customer who has none yet. The drafts opened, by id. */
  openPeriod(): Invoice[] {
    const period = this.currentPeriod();
    const open = new Set(this.invoices.list(period).map((invoice) => invoice.customerId));
    return this.subscriptions
      .all()
      .filter((subscription) => !open.has(subscription.customerId) && subscription.since < period.end)
      .map((subscription) => this.invoices.open(subscription.customerId, period));
  }

  /** Closes a period: finalizes each of its drafts. The invoices finalized, by id. */
  close(period: Period): Invoice[] {
    return this.invoices
      .list(period)
      .filter((invoice) => invoice.status === 'draft')
      .map((invoice) => this.invoices.finalize(invoice.id));
  }
}
