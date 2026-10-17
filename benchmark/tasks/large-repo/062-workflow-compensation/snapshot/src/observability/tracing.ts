import type { HistoryEvent } from '../runtime/history.js';

export interface Span {
  readonly name: string;
  readonly start: number;
  /** `null` while the span is still open. */
  readonly end: number | null;
  readonly attributes: Readonly<Record<string, string | number>>;
}

/**
 * Spans rebuilt from a history: one for the workflow, one per step attempt. An attempt's span runs from its
 * `step.started` to the next event about the same step.
 */
export function spansOf(events: readonly HistoryEvent[]): Span[] {
  const spans: Span[] = [];
  const first = events[0];
  if (first === undefined) {
    return spans;
  }
  const finished = events.find((event) => event.type === 'workflow.completed' || event.type === 'workflow.failed' || event.type === 'workflow.cancelled');
  spans.push({ name: 'workflow', start: first.at, end: finished?.at ?? null, attributes: { instance: first.instanceId } });
  events.forEach((event, index) => {
    if (event.type !== 'step.started') {
      return;
    }
    const step = event.detail.step;
    const closing = events.slice(index + 1).find((later) => later.detail.step === step && later.type !== 'step.started');
    spans.push({
      name: `step ${String(step)}`,
      start: event.at,
      end: closing?.at ?? null,
      attributes: { attempt: Number(event.detail.attempt ?? 0), outcome: closing?.type ?? 'open' },
    });
  });
  return spans;
}
