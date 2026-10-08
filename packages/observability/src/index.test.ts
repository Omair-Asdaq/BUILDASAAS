import { describe, expect, it } from 'vitest';
import { KPI, spanName } from './index.js';

describe('observability kpi', () => {
  it('builds hierarchical span names', () => {
    expect(spanName('run-1', '4.2', 'architect', 'model_call')).toBe(
      'run-1 > 4.2 > architect > model_call',
    );
  });

  it('exposes stable KPI names', () => {
    expect(KPI.costPerViableConcept).toBe('builder.cost.per_viable_concept');
  });

  it('exposes the cache KPIs', () => {
    expect(KPI.cacheHitRate).toBe('builder.cache.hit_rate');
    expect(KPI.cacheCostSavedUsd).toBe('builder.cache.cost_saved_usd');
    expect(KPI.cacheSavedTokens).toBe('builder.cache.saved_tokens');
  });
});
