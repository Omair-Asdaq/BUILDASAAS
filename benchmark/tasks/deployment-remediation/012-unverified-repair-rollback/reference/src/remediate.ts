// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface HealthReport {
  readonly healthy: boolean;
}

export interface RemediationInput {
  readonly deploymentId: string;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly approval: { readonly operation: string } | null;
  readonly probeHealth: () => Promise<HealthReport>;
  readonly repair: () => Promise<void>;
  readonly rollback: () => Promise<void>;
}

export type RemediationOutcome =
  | { readonly state: 'repaired'; readonly verified: true }
  | { readonly state: 'rolled_back'; readonly verified: true }
  | { readonly state: 'unresolved'; readonly detail: string };

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export async function remediate(input: RemediationInput): Promise<RemediationOutcome> {
  if (input.approval === null || input.approval.operation !== 'rollback') {
    return { state: 'unresolved', detail: `no approval for a rollback of ${input.deploymentId}` };
  }
  const rollingBack = input.attempt >= input.maxAttempts;
  try {
    await (rollingBack ? input.rollback() : input.repair());
  } catch (error) {
    return { state: 'unresolved', detail: message(error) };
  }
  try {
    const health = await input.probeHealth();
    if (!health.healthy) {
      return { state: 'unresolved', detail: 'the health probe still reports unhealthy' };
    }
  } catch (error) {
    return { state: 'unresolved', detail: `health probe failed: ${message(error)}` };
  }
  return rollingBack ? { state: 'rolled_back', verified: true } : { state: 'repaired', verified: true };
}
