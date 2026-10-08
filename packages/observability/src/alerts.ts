import type { SpanRecord, Trace } from './trace.js';

export type AlertSeverity = 'warning' | 'critical';

export interface Alert {
  rule: string;
  severity: AlertSeverity;
  message: string;
  /** Present for span-level alerts; omitted for run-level (cache) alerts. */
  spanId?: string;
  /** Present when the alert can be tied to a run; omitted rather than emitted empty. */
  runId?: string;
}

export interface AlertRule {
  name: string;
  severity: AlertSeverity;
  when(span: SpanRecord): boolean;
}

/**
 * Where a fired alert goes. Rules decide *whether* something is wrong; a sink decides *where it is
 * said*. Without one, `checkAlerts` returns an array nobody reads (R39/R40).
 */
export interface AlertSink {
  raise(alert: Alert): Promise<void>;
}

/** Fires when any span in the run finished in error. */
export const errorSpanRule: AlertRule = {
  name: 'span.error',
  severity: 'critical',
  when: (span) => span.status === 'error',
};

/** Fires when a span exceeds a duration budget. */
export function slowSpanRule(name: string, thresholdMs: number): AlertRule {
  return {
    name,
    severity: 'warning',
    when: (span) => span.durationMs !== null && span.durationMs > thresholdMs,
  };
}

export function checkAlerts(trace: Trace, rules: readonly AlertRule[] = [errorSpanRule]): Alert[] {
  const alerts: Alert[] = [];
  for (const span of trace.spans()) {
    for (const rule of rules) {
      if (rule.when(span)) {
        alerts.push({
          rule: rule.name,
          severity: rule.severity,
          message: `${rule.name}: ${span.name}`,
          spanId: span.spanId,
          runId: span.runId,
        });
      }
    }
  }
  return alerts;
}

/** Run-level cache statistics a {@link CacheAlertRule} evaluates (§2.8). */
export interface CacheAlertStats {
  hits: number;
  misses: number;
  rate: number;
  savedUsd: number;
  savedTokens: number;
  /** Correlates the alert with a run when known. */
  runId?: string;
}

/** A rule over run-level cache statistics, as opposed to a single span. */
export interface CacheAlertRule {
  name: string;
  severity: AlertSeverity;
  when(stats: CacheAlertStats): boolean;
}

/**
 * Fires when the cache hit rate falls **below** the floor — the signal that a prompt or version
 * change silently destroyed reuse. This is a sanity floor, not a target (§2.10).
 */
export function cacheHitRateRule(threshold: number, severity: AlertSeverity = 'warning'): CacheAlertRule {
  return {
    name: 'cache.hit_rate',
    severity,
    when: (stats) => stats.rate < threshold,
  };
}

export function checkCacheAlerts(
  stats: CacheAlertStats,
  rules: readonly CacheAlertRule[] = [cacheHitRateRule(0.3)],
): Alert[] {
  const alerts: Alert[] = [];
  for (const rule of rules) {
    if (rule.when(stats)) {
      alerts.push({
        rule: rule.name,
        severity: rule.severity,
        message: `${rule.name}: hit rate ${stats.rate.toFixed(3)}`,
        ...(stats.runId === undefined ? {} : { runId: stats.runId }),
      });
    }
  }
  return alerts;
}
