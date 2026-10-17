import type { AuthzService } from '../service.js';

export interface ServiceMetrics {
  readonly users: number;
  readonly groups: number;
  readonly resources: number;
  readonly bindings: number;
  readonly policyVersion: number;
  readonly cache: { readonly size: number; readonly hits: number; readonly misses: number; readonly hitRatio: number | null };
  readonly auditEntries: number;
}

/** Counts for a status page. */
export function metricsOf(service: AuthzService): ServiceMetrics {
  const cache = service.authorizer.cache;
  const hits = cache?.hits ?? 0;
  const misses = cache?.misses ?? 0;
  return {
    users: service.policy.directory.users().length,
    groups: service.policy.directory.groups().length,
    resources: service.policy.resources.size,
    bindings: service.policy.bindings().length,
    policyVersion: service.policy.version,
    cache: { size: cache?.size ?? 0, hits, misses, hitRatio: hits + misses === 0 ? null : hits / (hits + misses) },
    auditEntries: service.audit.size,
  };
}

/** The metrics in Prometheus text format. */
export function prometheus(metrics: ServiceMetrics): string {
  return [
    `gatekeeper_users ${metrics.users}`,
    `gatekeeper_groups ${metrics.groups}`,
    `gatekeeper_resources ${metrics.resources}`,
    `gatekeeper_bindings ${metrics.bindings}`,
    `gatekeeper_policy_version ${metrics.policyVersion}`,
    `gatekeeper_cache_entries ${metrics.cache.size}`,
    `gatekeeper_cache_hits_total ${metrics.cache.hits}`,
    `gatekeeper_cache_misses_total ${metrics.cache.misses}`,
    `gatekeeper_audit_entries ${metrics.auditEntries}`,
  ].join('\n');
}
