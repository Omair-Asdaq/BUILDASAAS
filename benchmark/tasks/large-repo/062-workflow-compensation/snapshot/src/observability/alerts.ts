import type { Metrics } from './metrics.js';

export interface AlertRule {
  readonly name: string;
  /** The counter divided by `over` (or taken as it is when `over` is not given). */
  readonly counter: string;
  readonly over?: string;
  /** The alert fires when the value is above this. */
  readonly above: number;
  /** A ratio is not judged until `over` has reached this many. */
  readonly minimum?: number;
}

export interface Alert {
  readonly rule: string;
  readonly value: number;
  readonly threshold: number;
}

/** The standard rules: too many failed workflows, too many retries per step. */
export const DEFAULT_RULES: readonly AlertRule[] = [
  { name: 'failure-ratio', counter: 'workflows.failed', over: 'workflows.started', above: 0.2, minimum: 10 },
  { name: 'retry-ratio', counter: 'steps.retried', over: 'steps.completed', above: 1, minimum: 20 },
];

/** The rules that fire on the metrics as they are now. */
export function evaluateAlerts(metrics: Metrics, rules: readonly AlertRule[] = DEFAULT_RULES): Alert[] {
  const out: Alert[] = [];
  for (const rule of rules) {
    const count = metrics.get(rule.counter);
    let value = count;
    if (rule.over !== undefined) {
      const base = metrics.get(rule.over);
      if (base === 0 || base < (rule.minimum ?? 0)) {
        continue;
      }
      value = count / base;
    }
    if (value > rule.above) {
      out.push({ rule: rule.name, value, threshold: rule.above });
    }
  }
  return out;
}
