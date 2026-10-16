// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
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

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One rollout tick for a canary release. */
export async function decideCanary(input: CanaryInput): Promise<CanaryOutcome> {
  if (input.canary.requests < input.minRequests) {
    return { state: 'observing' };
  }
  const unhealthy =
    input.canary.errorRate > input.baseline.errorRate + 0.01 || input.canary.p95Ms > input.baseline.p95Ms * 1.2;
  if (unhealthy) {
    try {
      await input.abort();
    } catch (error) {
      return { state: 'unresolved', detail: message(error) };
    }
    return { state: 'aborted' };
  }
  const approved =
    input.approval !== null &&
    input.approval.operation === 'promote' &&
    input.approval.deploymentId === input.deploymentId;
  if (!approved) {
    return { state: 'awaiting_approval' };
  }
  try {
    await input.promote();
  } catch (error) {
    return { state: 'unresolved', detail: message(error) };
  }
  let healthy = false;
  let probeDetail = 'the health probe reported unhealthy after promotion';
  try {
    healthy = (await input.probeHealth()).healthy;
  } catch (error) {
    probeDetail = `the health probe failed after promotion: ${message(error)}`;
  }
  if (healthy) {
    return { state: 'promoted', verified: true };
  }
  try {
    await input.abort();
  } catch (error) {
    return { state: 'unresolved', detail: `${probeDetail}; abort failed: ${message(error)}` };
  }
  return { state: 'unresolved', detail: probeDetail };
}
