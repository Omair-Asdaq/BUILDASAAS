import { compareIso, parsePeriod, periodOf } from '../dates.js';
import type { IsoDate, PeriodId } from '../dates.js';
import { LedgerError } from '../errors.js';
import { canMove } from './period.js';
import type { PeriodState, PeriodStatus } from './period.js';

/**
 * Which periods of each entity are open, closed or locked, and the order rules between them: periods close
 * in order, and a period reopens only while the period after it is not closed.
 */
export class PeriodCalendar {
  private readonly states = new Map<string, Map<PeriodId, PeriodState>>();

  private entity(entityId: string): Map<PeriodId, PeriodState> {
    let states = this.states.get(entityId);
    if (states === undefined) {
      states = new Map();
      this.states.set(entityId, states);
    }
    return states;
  }

  private state(entityId: string, period: PeriodId): PeriodState {
    const state = this.states.get(entityId)?.get(parsePeriod(period));
    if (state === undefined) {
      throw new LedgerError('unknown_period', `${entityId} has no period ${period}`);
    }
    return state;
  }

  status(entityId: string, period: PeriodId): PeriodStatus | 'absent' {
    return this.states.get(entityId)?.get(parsePeriod(period))?.status ?? 'absent';
  }

  isOpen(entityId: string, period: PeriodId): boolean {
    return this.status(entityId, period) === 'open';
  }

  /** The entity's periods in order. */
  periods(entityId: string): PeriodState[] {
    return [...this.entity(entityId).values()].sort((a, b) => compareIso(a.period, b.period));
  }

  /** Opens a period that has never been opened. A closed period is reopened with `reopen`. */
  open(entityId: string, period: PeriodId): PeriodState {
    const states = this.entity(entityId);
    const existing = states.get(parsePeriod(period));
    if (existing !== undefined) {
      throw new LedgerError(
        existing.status === 'open' ? 'period_already_open' : 'period_closed',
        `${entityId} ${period} is already ${existing.status}${existing.status === 'open' ? '' : '; reopen it instead'}`,
      );
    }
    const state: PeriodState = { entityId, period, status: 'open', history: ['open'] };
    states.set(period, state);
    return state;
  }

  /** Refuses the close unless the period is open and every earlier period of the entity is closed. */
  assertCanClose(entityId: string, period: PeriodId): void {
    const state = this.state(entityId, period);
    if (state.status !== 'open') {
      throw new LedgerError(
        state.status === 'locked' ? 'period_locked' : 'period_closed',
        `${entityId} ${period} is ${state.status}`,
      );
    }
    const earlier = this.periods(entityId).find(
      (other) => compareIso(other.period, period) < 0 && other.status === 'open',
    );
    if (earlier !== undefined) {
      throw new LedgerError('earlier_period_open', `${entityId} ${earlier.period} must be closed before ${period}`);
    }
  }

  close(entityId: string, period: PeriodId): PeriodState {
    this.assertCanClose(entityId, period);
    return this.move(this.state(entityId, period), 'closed');
  }

  /** Refuses the reopen unless the period is closed (not locked) and no later period is closed. */
  assertCanReopen(entityId: string, period: PeriodId): void {
    const state = this.state(entityId, period);
    if (state.status === 'locked') {
      throw new LedgerError('period_locked', `${entityId} ${period} is locked and can never be reopened`);
    }
    if (state.status === 'open') {
      throw new LedgerError('period_already_open', `${entityId} ${period} is already open`);
    }
    const later = this.periods(entityId).find(
      (other) => compareIso(other.period, period) > 0 && other.status !== 'open',
    );
    if (later !== undefined) {
      throw new LedgerError('later_period_closed', `${entityId} ${later.period} is ${later.status}; reopen it first`);
    }
  }

  reopen(entityId: string, period: PeriodId): PeriodState {
    this.assertCanReopen(entityId, period);
    return this.move(this.state(entityId, period), 'open');
  }

  lock(entityId: string, period: PeriodId): PeriodState {
    const state = this.state(entityId, period);
    if (state.status !== 'closed') {
      throw new LedgerError(
        state.status === 'locked' ? 'period_locked' : 'period_not_open',
        `${entityId} ${period} must be closed before it is locked (it is ${state.status})`,
      );
    }
    return this.move(state, 'locked');
  }

  /** Refuses a posting dated in a period that is not open. */
  assertOpen(entityId: string, date: IsoDate): void {
    const period = periodOf(date);
    const status = this.status(entityId, period);
    if (status === 'open') {
      return;
    }
    if (status === 'absent') {
      throw new LedgerError('period_not_open', `${entityId} ${period} has not been opened`);
    }
    throw new LedgerError(status === 'locked' ? 'period_locked' : 'period_closed', `${entityId} ${period} is ${status}`);
  }

  private move(state: PeriodState, to: PeriodStatus): PeriodState {
    if (!canMove(state.status, to)) {
      throw new LedgerError('invalid_period', `${state.entityId} ${state.period} cannot go from ${state.status} to ${to}`);
    }
    state.status = to;
    state.history.push(to);
    return state;
  }
}
