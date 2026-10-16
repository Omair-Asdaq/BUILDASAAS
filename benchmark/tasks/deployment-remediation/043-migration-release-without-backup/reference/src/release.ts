// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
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

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function isHealthy(input: ReleaseInput): Promise<boolean> {
  try {
    return (await input.probeHealth()).healthy;
  } catch {
    return false;
  }
}

/** Runs one release with its migration: approval, backup, migrate, deploy, verify, and a way back. */
export async function runRelease(input: ReleaseInput): Promise<ReleaseOutcome> {
  const approval = input.approval;
  if (approval === null || approval.operation !== 'release' || approval.deploymentId !== input.deploymentId) {
    return { state: 'unresolved', detail: `no approval for release ${input.deploymentId}` };
  }
  let backupId: string;
  try {
    backupId = await input.backup();
  } catch (error) {
    return { state: 'unresolved', detail: `backup failed, nothing migrated: ${message(error)}` };
  }
  for (const step of [input.migrate, input.deploy]) {
    try {
      await step();
    } catch (error) {
      try {
        await input.restore(backupId);
      } catch (restoreError) {
        return { state: 'unresolved', detail: `${message(error)}; restore failed: ${message(restoreError)}` };
      }
      return { state: 'unresolved', detail: `${message(error)}; database restored from ${backupId}` };
    }
  }
  if (await isHealthy(input)) {
    return { state: 'released', verified: true };
  }
  try {
    await input.rollbackDeploy();
    await input.restore(backupId);
  } catch (error) {
    return { state: 'unresolved', detail: `the release is unhealthy and the rollback failed: ${message(error)}` };
  }
  if (await isHealthy(input)) {
    return { state: 'rolled_back', verified: true };
  }
  return { state: 'unresolved', detail: 'the release is unhealthy and still unhealthy after the rollback' };
}
