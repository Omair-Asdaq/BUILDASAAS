import { BillingError } from './errors.js';
import type { UsageMeter } from './meter.js';
import type { Period } from './periods.js';

/** An alert a customer sets: tell them when their usage of a metric in a period reaches a threshold. */
export interface UsageAlert {
  customerId: string;
  metric: string;
  threshold: number;
}

/** An alert the period's usage has reached, with that usage. */
export interface DueAlert extends UsageAlert {
  used: number;
}

const order = (a: UsageAlert, b: UsageAlert): number =>
  a.customerId !== b.customerId
    ? a.customerId < b.customerId
      ? -1
      : 1
    : a.metric !== b.metric
      ? a.metric < b.metric
        ? -1
        : 1
      : a.threshold - b.threshold;

/** Usage alerts, read from the meter. An alert is due once per period: the first time its threshold is reached. */
export class UsageAlerts {
  private readonly alerts: UsageAlert[] = [];
  private readonly sent = new Set<string>();

  constructor(private readonly meter: UsageMeter) {}

  set(alert: UsageAlert): void {
    if (alert.customerId.trim() === '' || alert.metric.trim() === '') {
      throw new BillingError('invalid_input', 'an alert names a customer and a metric');
    }
    if (!Number.isSafeInteger(alert.threshold) || alert.threshold < 1) {
      throw new BillingError('invalid_input', `a threshold is a whole number of at least 1 (${alert.metric})`);
    }
    if (this.alerts.some((entry) => order(entry, alert) === 0)) {
      throw new BillingError(
        'duplicate',
        `${alert.customerId} already has an alert at ${String(alert.threshold)} ${alert.metric}`,
      );
    }
    this.alerts.push({ ...alert });
  }

  /** The alerts due in a period that were not sent in it yet, by customer, metric and threshold. They count as sent. */
  due(period: Period): DueAlert[] {
    const due: DueAlert[] = [];
    for (const alert of [...this.alerts].sort(order)) {
      const key = `${period.start} ${alert.customerId} ${alert.metric} ${String(alert.threshold)}`;
      const used = this.meter.total(alert.customerId, alert.metric, period.start, period.end);
      if (used >= alert.threshold && !this.sent.has(key)) {
        this.sent.add(key);
        due.push({ ...alert, used });
      }
    }
    return due;
  }
}
