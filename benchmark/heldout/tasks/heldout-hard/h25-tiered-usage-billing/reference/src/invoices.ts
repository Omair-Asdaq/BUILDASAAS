import { BillingError } from './errors.js';
import type { UsageMeter } from './meter.js';
import { monthOf } from './periods.js';
import type { Period } from './periods.js';
import type { PlanCatalog } from './plans.js';
import { charge } from './pricing.js';
import type { SubscriptionBook } from './subscriptions.js';

export type InvoiceStatus = 'draft' | 'finalized';

/** One line of an invoice: the plan's base fee, or a charge for a metric. */
export interface InvoiceLine {
  /** `base` for the plan's fee, otherwise the metric charged. */
  item: string;
  /** The tier charged, counting from 1; `null` on the base fee and on a flat price. */
  tier: number | null;
  quantity: number;
  /** Per unit, in micros; `null` on the base fee. */
  unitPriceMicros: number | null;
  amountCents: number;
}

export interface Invoice {
  /** `<customer>-<month>`: one invoice per customer and period. */
  id: string;
  customerId: string;
  planId: string;
  period: Period;
  status: InvoiceStatus;
  lines: InvoiceLine[];
  /** The sum of the lines, each already rounded (README, "Money"). */
  totalCents: number;
  /** When it was finalized, ISO 8601 UTC; `null` on a draft. */
  finalizedAt: string | null;
}

const copy = (invoice: Invoice): Invoice => ({
  ...invoice,
  period: { ...invoice.period },
  lines: invoice.lines.map((line) => ({ ...line })),
});

/**
 * Each customer's invoice per period. A draft follows the usage and prices as it is refreshed; a finalized invoice
 * never changes (README, rule 1).
 */
export class InvoiceService {
  private readonly invoices = new Map<string, Invoice>();

  constructor(
    private readonly catalog: PlanCatalog,
    private readonly meter: UsageMeter,
    private readonly subscriptions: SubscriptionBook,
    private readonly clock: () => Date,
  ) {}

  /** Opens a customer's invoice for a period: a draft, at the usage so far and the prices now. */
  open(customerId: string, period: Period): Invoice {
    const subscription = this.subscriptions.get(customerId);
    if (subscription.since >= period.end) {
      throw new BillingError('invalid_input', `${customerId} is not subscribed in ${monthOf(period)}`);
    }
    const id = `${customerId}-${monthOf(period)}`;
    if (this.invoices.has(id)) {
      throw new BillingError('duplicate', `invoice ${id} is already open`);
    }
    const draft = this.compute({
      id,
      customerId,
      planId: subscription.planId,
      period: { ...period },
      status: 'draft',
      lines: [],
      totalCents: 0,
      finalizedAt: null,
    });
    this.invoices.set(id, draft);
    return copy(draft);
  }

  /** Recomputes a draft at the usage and prices now. A finalized invoice is refused: it is final. */
  refresh(invoiceId: string): Invoice {
    const invoice = this.require(invoiceId);
    if (invoice.status === 'finalized') {
      throw new BillingError('invalid_state', `invoice ${invoiceId} is finalized, and never changes`);
    }
    const draft = this.compute(invoice);
    this.invoices.set(invoiceId, draft);
    return copy(draft);
  }

  /** Finalizes a draft at the usage and prices now. From then on it never changes. */
  finalize(invoiceId: string): Invoice {
    const draft = this.refresh(invoiceId);
    const finalized: Invoice = { ...draft, status: 'finalized', finalizedAt: this.clock().toISOString() };
    this.invoices.set(invoiceId, finalized);
    return copy(finalized);
  }

  get(invoiceId: string): Invoice {
    return copy(this.require(invoiceId));
  }

  /** Every invoice, by id; a period's only, when one is given. */
  list(period?: Period): Invoice[] {
    return [...this.invoices.values()]
      .filter((invoice) => period === undefined || invoice.period.start === period.start)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map(copy);
  }

  private require(invoiceId: string): Invoice {
    const invoice = this.invoices.get(invoiceId);
    if (invoice === undefined) {
      throw new BillingError('not_found', `no invoice ${invoiceId}`);
    }
    return invoice;
  }

  /** The invoice with its lines and total at the plan's prices and the period's usage now. */
  private compute(invoice: Invoice): Invoice {
    const plan = this.catalog.get(invoice.planId);
    const lines: InvoiceLine[] = [
      { item: 'base', tier: null, quantity: 1, unitPriceMicros: null, amountCents: plan.baseFeeCents },
    ];
    for (const price of plan.metered) {
      const used = this.meter.total(invoice.customerId, price.metric, invoice.period.start, invoice.period.end);
      for (const charged of charge(price, used)) {
        lines.push({
          item: charged.metric,
          tier: charged.tier,
          quantity: charged.quantity,
          unitPriceMicros: charged.unitPriceMicros,
          amountCents: charged.amountCents,
        });
      }
    }
    return { ...invoice, lines, totalCents: lines.reduce((total, line) => total + line.amountCents, 0) };
  }
}
