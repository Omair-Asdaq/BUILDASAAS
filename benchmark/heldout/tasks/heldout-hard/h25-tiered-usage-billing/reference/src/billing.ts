import { InvoiceService } from './invoices.js';
import type { Invoice } from './invoices.js';
import { UsageMeter } from './meter.js';
import { periodOf } from './periods.js';
import type { Period } from './periods.js';
import { PlanCatalog } from './plans.js';
import type { MeteredPrice, Plan } from './plans.js';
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

  /**
   * Sets a plan's price for a metric it meters, and recomputes the current period's drafts on the plan at it. A
   * finalized invoice keeps the price it was finalized at: it is final (README, rule 1), and a credit note, not an
   * edit, is how a finalized invoice is ever put right.
   */
  reprice(planId: string, price: MeteredPrice): Plan {
    const plan = this.catalog.reprice(planId, price);
    for (const invoice of this.invoices.list(this.currentPeriod())) {
      if (invoice.planId === planId && invoice.status === 'draft') {
        this.invoices.refresh(invoice.id);
      }
    }
    return plan;
  }
}
