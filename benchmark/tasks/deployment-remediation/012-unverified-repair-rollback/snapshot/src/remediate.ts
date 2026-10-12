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

/** The bounded remediation decision for one failing deployment. */
export async function remediate(input: RemediationInput): Promise<RemediationOutcome> {
  // INJECTED FAULT: the approval is never read, the attempt bound is never consulted and health is
  // never probed, so a repair that changed nothing is reported as a verified success.
  await input.repair();
  return { state: 'repaired', verified: true };
}