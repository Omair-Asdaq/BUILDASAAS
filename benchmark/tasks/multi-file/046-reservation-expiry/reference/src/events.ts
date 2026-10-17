export type InventoryEvent =
  | { readonly type: 'received'; readonly sku: string; readonly quantity: number; readonly at: number }
  | { readonly type: 'adjusted'; readonly sku: string; readonly delta: number; readonly reason: string; readonly at: number }
  | { readonly type: 'reserved'; readonly reservationId: string; readonly at: number }
  | { readonly type: 'released'; readonly reservationId: string; readonly at: number }
  | { readonly type: 'expired'; readonly reservationId: string; readonly at: number }
  | { readonly type: 'ordered'; readonly reservationId: string; readonly orderId: string; readonly at: number };

export type InventoryEventType = InventoryEvent['type'];

/** Append-only, in the order things happened. */
export class EventLog {
  private readonly events: InventoryEvent[] = [];

  record(event: InventoryEvent): void {
    this.events.push(event);
  }

  all(): InventoryEvent[] {
    return [...this.events];
  }

  ofType<T extends InventoryEventType>(type: T): Extract<InventoryEvent, { type: T }>[] {
    return this.events.filter((event): event is Extract<InventoryEvent, { type: T }> => event.type === type);
  }
}
