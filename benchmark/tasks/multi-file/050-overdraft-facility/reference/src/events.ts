interface Base {
  readonly accountId: string;
  /** Milliseconds since the epoch. */
  readonly at: number;
}

export type LedgerEvent =
  | (Base & { readonly type: 'opened'; readonly owner: string; readonly currency: string })
  | (Base & { readonly type: 'deposited'; readonly amount: number; readonly reference: string })
  | (Base & { readonly type: 'withdrew'; readonly amount: number; readonly reference: string })
  | (Base & { readonly type: 'transferred_out'; readonly amount: number; readonly to: string; readonly transferId: string })
  | (Base & { readonly type: 'transferred_in'; readonly amount: number; readonly from: string; readonly transferId: string })
  | (Base & { readonly type: 'overdraft_set'; readonly limit: number })
  | (Base & { readonly type: 'frozen'; readonly reason: string })
  | (Base & { readonly type: 'unfrozen' })
  | (Base & { readonly type: 'closed' });

export type LedgerEventType = LedgerEvent['type'];

/** An event as stored: in its stream, at a version (1 for the stream's first event). */
export interface StoredEvent {
  readonly stream: string;
  readonly version: number;
  /** Its place among every event in the store, from 1. */
  readonly position: number;
  readonly event: LedgerEvent;
}

/** How an event moves the balance: positive in, negative out, 0 when it moves no money. */
export function balanceEffect(event: LedgerEvent): number {
  switch (event.type) {
    case 'deposited':
    case 'transferred_in':
      return event.amount;
    case 'withdrew':
    case 'transferred_out':
      return -event.amount;
    default:
      return 0;
  }
}
