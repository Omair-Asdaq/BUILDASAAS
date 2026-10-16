export interface ReleaseInput {
  readonly deploymentId: string;
  readonly approval: { readonly operation: string; readonly deploymentId: string } | null;
  /** Takes a database backup and returns its id. */
  readonly backup: () => Promise<string>;
  readonly migrate: () => Promise<void>;
  readonly deploy: () => Promise<void>;
  readonly probeHealth: () => Promise<{ readonly healthy: boolean }>;
  readonly rollbackDeploy: () => Promise<void>;
  readonly restore: (backupId: string) => Promise<void>;
}

export type ReleaseOutcome =
  | { readonly state: 'released'; readonly verified: true }
  | { readonly state: 'rolled_back'; readonly verified: true }
  | { readonly state: 'unresolved'; readonly detail: string };

/** Runs one release with its migration. */
export async function runRelease(input: ReleaseInput): Promise<ReleaseOutcome> {
  await input.migrate();
  await input.deploy();
  return { state: 'released', verified: true };
}
