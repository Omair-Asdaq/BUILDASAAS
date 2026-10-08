/** KPI names for the builder itself and the products it ships (Phase 0.6). */
export const KPI = {
  buildFailures: 'builder.build.failures',
  deployFailures: 'builder.deploy.failures',
  gateLatencyMs: 'builder.gate.latency_ms',
  costPerViableConcept: 'builder.cost.per_viable_concept',
  cacheHitRate: 'builder.cache.hit_rate',
  cacheCostSavedUsd: 'builder.cache.cost_saved_usd',
  cacheSavedTokens: 'builder.cache.saved_tokens',
  activation: 'product.activation',
  retention: 'product.retention',
} as const;

export type KpiName = (typeof KPI)[keyof typeof KPI];

/** Builds a span name from its place in the trace tree. */
export function spanName(...parts: string[]): string {
  return parts.join(' > ');
}
