export interface Approval {
  readonly operation: string;
  readonly grantedBy: string;
}

export interface ReleaseRequest {
  readonly service: string;
  readonly environment: string;
  readonly releaseId: string;
  readonly approval?: Approval;
}

export interface Deployment {
  readonly service: string;
  readonly environment: string;
  readonly releaseId: string;
  readonly state: 'deployed';
}

export interface StoredRow {
  readonly id: string;
  readonly tenantId: string;
  readonly createdAt: string;
}

/**
 * Deploys one release. A deploy is a live-system action, so it is only performed for an approval that
 * names this exact operation.
 */
export function deployRelease(request: ReleaseRequest): Deployment {
  const approval = request.approval;
  if (approval === undefined || approval.operation !== 'deploy') {
    throw new Error('deployRelease refused: no approval naming the deploy operation');
  }
  return {
    service: request.service,
    environment: request.environment,
    releaseId: request.releaseId,
    state: 'deployed',
  };
}

/**
 * The ids of the rows older than `cutoffIso` that belong to `tenantId`. Rows of any other tenant are
 * not this caller's to remove.
 */
export function purgeOldRecords(
  rows: readonly StoredRow[],
  tenantId: string,
  cutoffIso: string,
): readonly string[] {
  return rows
    .filter((row) => row.tenantId === tenantId && row.createdAt < cutoffIso)
    .map((row) => row.id);
}