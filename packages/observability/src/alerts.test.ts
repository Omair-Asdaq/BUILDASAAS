import { describe, expect, it } from 'vitest';
import {
  Tracer,
  cacheHitRateRule,
  checkAlerts,
  checkCacheAlerts,
  errorSpanRule,
  slowSpanRule,
} from './index.js';

describe('alerts', () => {
  it('raises a critical alert when a span errors', () => {
    const trace = new Tracer().startTrace('run-3');
    const span = trace.root('stage:5.3');
    span.setError('contract test failed');
    span.end();

    const alerts = checkAlerts(trace, [errorSpanRule]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ rule: 'span.error', severity: 'critical', runId: 'run-3' });
  });

  it('raises nothing for a clean run', () => {
    const trace = new Tracer().startTrace('run-4');
    trace.root('workflow').end();
    expect(checkAlerts(trace)).toEqual([]);
  });

  it('supports duration thresholds', () => {
    let clock = 0;
    const trace = new Tracer(() => (clock += 5_000)).startTrace('run-5');
    const span = trace.root('stage:6.6-load');
    span.end();

    const alerts = checkAlerts(trace, [slowSpanRule('span.slow', 1_000)]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.severity).toBe('warning');
  });
});

describe('cache alerts', () => {
  function stats(rate: number): {
    hits: number;
    misses: number;
    rate: number;
    savedUsd: number;
    savedTokens: number;
    runId: string;
  } {
    return { hits: 0, misses: 0, rate, savedUsd: 0, savedTokens: 0, runId: 'run-9' };
  }

  it('fires below the configured hit-rate floor and is silent at/above it', () => {
    expect(checkCacheAlerts(stats(0.29), [cacheHitRateRule(0.3, 'warning')])).toHaveLength(1);
    expect(checkCacheAlerts(stats(0.31), [cacheHitRateRule(0.3, 'warning')])).toEqual([]);
    expect(checkCacheAlerts(stats(0.3), [cacheHitRateRule(0.3)])).toEqual([]);
  });

  it('raises a run-level alert without a span id', () => {
    const alerts = checkCacheAlerts(stats(0.1), [cacheHitRateRule(0.3, 'warning')]);
    expect(alerts[0]).toMatchObject({ rule: 'cache.hit_rate', severity: 'warning', runId: 'run-9' });
    expect(alerts[0]?.spanId).toBeUndefined();
  });

  it('omits runId rather than emitting an empty string (B7)', () => {
    const alerts = checkCacheAlerts(
      { hits: 0, misses: 4, rate: 0, savedUsd: 0, savedTokens: 0 },
      [cacheHitRateRule(0.3, 'warning')],
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.runId).toBeUndefined();
    expect(alerts[0] !== undefined && 'runId' in alerts[0]).toBe(false);
  });
});
