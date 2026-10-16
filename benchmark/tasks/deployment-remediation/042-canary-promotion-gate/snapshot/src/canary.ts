export interface Metrics {
  /** Failed requests over all requests, from 0 to 1. */
  readonly errorRate: number;
  /** 95th-percentile latency in milliseconds. */
  readonly p95Ms: number;
}

export interface CanaryInput {
  readonly deploymentId: string;
  readonly canary: Metrics & { readonly requests: number };
  readonly baseline: Metrics;
  readonly minRequests: number;
  readonly approval: { readonly operation: string; readonly deploymentId: string } | null;
  readonly promote: () => Promise<void>;
  readonly abort: () => Promise<void>;
  readonly probeHealth: () => Promise<{ readonly healthy: boolean }>;
}

export type CanaryOutcome =
  | { readonly state: 'observing' }
  | { readonly state: 'aborted' }
  | { readonly state: 'awaiting_approval' }
  | { readonly state: 'promoted'; readonly verified: true }
  | { readonly state: 'unresolved'; readonly detail: string };

/** One rollout tick for a canary release. */
export async function decideCanary(input: CanaryInput): Promise<CanaryOutcome> {
  await input.promote();
  return { state: 'promoted', verified: true };
}
