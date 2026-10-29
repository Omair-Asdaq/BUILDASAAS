import type { JsonValue } from '../json.js';

export type HistoryEventType =
  | 'workflow.started'
  | 'step.started'
  | 'step.completed'
  | 'step.retrying'
  | 'step.failed'
  | 'step.waiting'
  | 'signal.received'
  | 'workflow.completed'
  | 'workflow.failed'
  | 'workflow.cancelled'
  | 'workflow.compensating'
  | 'compensation.started'
  | 'compensation.retrying'
  | 'compensation.completed'
  | 'compensation.failed'
  | 'compensation.skipped'
  | 'workflow.compensated'
  | 'workflow.compensation_failed';

export interface HistoryEvent {
  /** The event's position in its instance's history, from 1. */
  readonly seq: number;
  readonly instanceId: string;
  readonly type: HistoryEventType;
  readonly at: number;
  readonly detail: Readonly<Record<string, JsonValue>>;
}

export type NewEvent = Omit<HistoryEvent, 'seq'>;

/** The types of an instance's events, in order: what most assertions about a run look at. */
export function typesOf(events: readonly HistoryEvent[]): HistoryEventType[] {
  return events.map((event) => event.type);
}

/** The events of one type, in order. */
export function ofType(events: readonly HistoryEvent[], type: HistoryEventType): HistoryEvent[] {
  return events.filter((event) => event.type === type);
}
