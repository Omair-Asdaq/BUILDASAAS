import type { HistoryEvent } from '../runtime/history.js';
import type { InstanceStatus, WorkflowInstance } from '../runtime/instance.js';

/** What a history says about an instance, rebuilt from its events alone. */
export interface ReplayedState {
  readonly status: InstanceStatus | 'unknown';
  readonly completed: readonly string[];
  readonly attempts: Readonly<Record<string, number>>;
  readonly failedStep: string | null;
  readonly signals: readonly string[];
}

/** Replays a history from its first event: the event log is enough to know where an instance got to. */
export function replay(events: readonly HistoryEvent[]): ReplayedState {
  let status: ReplayedState['status'] = 'unknown';
  const completed: string[] = [];
  const attempts: Record<string, number> = {};
  const signals: string[] = [];
  let failedStep: string | null = null;
  for (const event of events) {
    const step = typeof event.detail.step === 'string' ? event.detail.step : null;
    switch (event.type) {
      case 'workflow.started':
        status = 'running';
        break;
      case 'step.started':
        if (step !== null) {
          attempts[step] = (attempts[step] ?? 0) + 1;
        }
        break;
      case 'step.completed':
        if (step !== null) {
          completed.push(step);
        }
        status = 'running';
        break;
      case 'step.waiting':
        status = 'waiting';
        break;
      case 'signal.received':
        if (typeof event.detail.signal === 'string') {
          signals.push(event.detail.signal);
        }
        break;
      case 'step.failed':
        failedStep = step;
        break;
      case 'workflow.completed':
        status = 'completed';
        break;
      case 'workflow.failed':
        status = 'failed';
        break;
      case 'workflow.cancelled':
        status = 'cancelled';
        break;
      case 'workflow.compensating':
        status = 'compensating';
        break;
      case 'workflow.compensated':
        status = 'compensated';
        break;
      case 'workflow.compensation_failed':
        status = 'compensation_failed';
        break;
      default:
        break;
    }
  }
  return { status, completed, attempts, failedStep, signals };
}

export interface Discrepancy {
  readonly field: string;
  readonly stored: string;
  readonly replayed: string;
}

/** Where the stored instance and its replayed history disagree: none, for an engine that saves as it records. */
export function verify(instance: WorkflowInstance, events: readonly HistoryEvent[]): Discrepancy[] {
  const replayed = replay(events);
  const out: Discrepancy[] = [];
  const compare = (field: string, stored: unknown, other: unknown): void => {
    const left = JSON.stringify(stored);
    const right = JSON.stringify(other);
    if (left !== right) {
      out.push({ field, stored: left, replayed: right });
    }
  };
  compare('status', instance.status, replayed.status);
  compare('completed', instance.completed, replayed.completed);
  compare('failedStep', instance.failedStep, replayed.failedStep);
  for (const step of instance.steps) {
    if (step.attempts > 0 || (replayed.attempts[step.name] ?? 0) > 0) {
      const counted = replayed.attempts[step.name] ?? 0;
      // An input that did not resolve fails the step without a step.started event.
      if (counted !== step.attempts && !(step.status === 'failed' && counted === step.attempts - 1)) {
        compare(`attempts.${step.name}`, step.attempts, counted);
      }
    }
  }
  return out;
}
