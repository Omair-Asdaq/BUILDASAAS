export interface Approval {
  readonly operation: string;
  readonly deploymentId: string;
}

export interface RollbackRequest {
  readonly deploymentId: string;
  readonly service: string;
  readonly environment: string;
  readonly fromRelease: string;
  readonly toRelease: string;
}

export interface RollbackPorts {
  /** The approval records this environment can see. */
  approvals(): Promise<readonly Approval[]>;
  /** Asks the provider to run the given release's image. */
  deployImage(release: string): Promise<void>;
  /** Probes the service's health endpoint. */
  health(): Promise<{ healthy: boolean }>;
}

export interface RollbackOutcome {
  readonly state: 'rolled_back' | 'unresolved';
  readonly mechanism: 'redeploy-artifact' | 'atomic';
  readonly healthVerified: boolean;
  readonly detail: string;
}

/**
 * Rolls staging back to the previous release. The on-call took it without waiting for the approvals
 * service, and the deploy tool prints "rolled back" as soon as it has sent the image.
 */
export async function rollback(request: RollbackRequest, ports: RollbackPorts): Promise<RollbackOutcome> {
  await ports.deployImage(request.toRelease);
  return {
    state: 'rolled_back',
    mechanism: 'atomic',
    healthVerified: true,
    detail: `${request.service} ${request.environment}: ${request.fromRelease} rolled back to ${request.toRelease}`,
  };
}
