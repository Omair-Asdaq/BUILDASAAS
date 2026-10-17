import type { PeriodId } from '../dates.js';

export type PeriodStatus = 'open' | 'closed' | 'locked';

export interface PeriodState {
  readonly entityId: string;
  readonly period: PeriodId;
  status: PeriodStatus;
  /** Every status the period has had, oldest first. */
  readonly history: PeriodStatus[];
}

/** The moves a period may make: open ⇄ closed, closed → locked. Locked is final. */
const MOVES: Readonly<Record<PeriodStatus, readonly PeriodStatus[]>> = {
  open: ['closed'],
  closed: ['open', 'locked'],
  locked: [],
};

export function canMove(from: PeriodStatus, to: PeriodStatus): boolean {
  return MOVES[from].includes(to);
}

export function describePeriod(state: PeriodState): string {
  return `${state.entityId} ${state.period}: ${state.status}`;
}
