export type BillingEvent =
  | { readonly type: 'subscribed'; readonly subscriptionId: string; readonly planId: string; readonly on: string }
  | { readonly type: 'renewed'; readonly subscriptionId: string; readonly planId: string; readonly on: string }
  | { readonly type: 'canceled'; readonly subscriptionId: string; readonly on: string }
  | {
      readonly type: 'plan_changed';
      readonly subscriptionId: string;
      readonly from: string;
      readonly to: string;
      readonly on: string;
    }
  | { readonly type: 'invoiced'; readonly subscriptionId: string; readonly invoiceId: string; readonly on: string };

export type BillingEventType = BillingEvent['type'];

/** Append-only: an event, once recorded, is never changed or removed. */
export class EventLog {
  private readonly events: BillingEvent[] = [];

  record(event: BillingEvent): void {
    this.events.push(event);
  }

  all(): BillingEvent[] {
    return [...this.events];
  }

  forSubscription(subscriptionId: string): BillingEvent[] {
    return this.events.filter((event) => event.subscriptionId === subscriptionId);
  }

  ofType<T extends BillingEventType>(type: T): Extract<BillingEvent, { type: T }>[] {
    return this.events.filter((event): event is Extract<BillingEvent, { type: T }> => event.type === type);
  }
}
