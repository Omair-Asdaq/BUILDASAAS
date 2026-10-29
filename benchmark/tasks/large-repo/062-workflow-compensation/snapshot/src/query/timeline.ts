import type { HistoryEvent } from '../runtime/history.js';

export interface StepTimeline {
  readonly step: string;
  readonly attempts: number;
  readonly firstStarted: number | null;
  readonly finished: number | null;
  readonly outcome: 'completed' | 'failed' | 'waiting' | 'running';
}

/** Per step, from the history: how many attempts, when it began and ended, and how it ended. */
export function timeline(events: readonly HistoryEvent[]): StepTimeline[] {
  const byStep = new Map<string, { attempts: number; firstStarted: number | null; finished: number | null; outcome: StepTimeline['outcome'] }>();
  const entry = (step: string) => {
    let value = byStep.get(step);
    if (value === undefined) {
      value = { attempts: 0, firstStarted: null, finished: null, outcome: 'running' };
      byStep.set(step, value);
    }
    return value;
  };
  for (const event of events) {
    const step = event.detail.step;
    if (typeof step !== 'string') {
      continue;
    }
    const value = entry(step);
    switch (event.type) {
      case 'step.started':
        value.attempts += 1;
        value.firstStarted ??= event.at;
        break;
      case 'step.completed':
        value.finished = event.at;
        value.outcome = 'completed';
        break;
      case 'step.failed':
        value.finished = event.at;
        value.outcome = 'failed';
        break;
      case 'step.waiting':
        value.firstStarted ??= event.at;
        value.outcome = 'waiting';
        break;
      default:
        break;
    }
  }
  return [...byStep.entries()].map(([step, value]) => ({ step, ...value }));
}
