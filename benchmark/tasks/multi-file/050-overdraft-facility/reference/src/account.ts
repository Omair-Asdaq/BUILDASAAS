import type { LedgerEvent } from './events.js';

export type AccountStatus = 'open' | 'frozen' | 'closed';

export interface AccountState {
  readonly id: string;
  /** False until the stream holds its `opened` event. */
  readonly exists: boolean;
  readonly owner: string;
  readonly currency: string;
  readonly balance: number;
  /** How far below zero the balance may go, in minor units: 0 without an overdraft. */
  readonly overdraftLimit: number;
  readonly status: AccountStatus;
  readonly frozenReason: string | null;
  /** How many events the stream holds: the version a new event is appended after. */
  readonly version: number;
}

export function emptyAccount(id: string): AccountState {
  return {
    id,
    exists: false,
    owner: '',
    currency: '',
    balance: 0,
    overdraftLimit: 0,
    status: 'open',
    frozenReason: null,
    version: 0,
  };
}

/** The state after one more event. */
export function apply(state: AccountState, event: LedgerEvent): AccountState {
  const next = { ...state, version: state.version + 1 };
  switch (event.type) {
    case 'opened':
      return { ...next, exists: true, owner: event.owner, currency: event.currency };
    case 'deposited':
    case 'transferred_in':
      return { ...next, balance: state.balance + event.amount };
    case 'withdrew':
    case 'transferred_out':
      return { ...next, balance: state.balance - event.amount };
    case 'overdraft_set':
      return { ...next, overdraftLimit: event.limit };
    case 'frozen':
      return { ...next, status: 'frozen', frozenReason: event.reason };
    case 'unfrozen':
      return { ...next, status: 'open', frozenReason: null };
    case 'closed':
      return { ...next, status: 'closed' };
    default: {
      const unknown: never = event;
      throw new Error(`no rule for event ${JSON.stringify(unknown)}`);
    }
  }
}

/** An account's state: its events, in order, applied to an empty account. */
export function replay(id: string, events: readonly LedgerEvent[]): AccountState {
  return events.reduce(apply, emptyAccount(id));
}
