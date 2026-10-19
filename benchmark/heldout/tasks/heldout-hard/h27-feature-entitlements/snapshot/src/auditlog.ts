import { AppError } from './errors.js';
import type { WorkspaceDirectory } from './workspaces.js';

export interface AuditEntry {
  workspaceId: string;
  at: string;
  actor: string;
  action: string;
  target: string;
}

/** What was done in each workspace. Recorded on every plan; read on plans with the audit log. */
export class AuditLog {
  private readonly entries: AuditEntry[] = [];

  constructor(
    private readonly workspaces: WorkspaceDirectory,
    private readonly clock: () => Date,
  ) {}

  record(workspaceId: string, actor: string, action: string, target: string): void {
    this.entries.push({ workspaceId, at: this.clock().toISOString(), actor, action, target });
  }

  /** A workspace's entries, oldest first. */
  read(workspaceId: string): AuditEntry[] {
    const { planId } = this.workspaces.get(workspaceId);
    if (planId !== 'team' && planId !== 'business') {
      throw new AppError('forbidden', `${workspaceId}'s plan does not include the audit log`);
    }
    return this.entries.filter((entry) => entry.workspaceId === workspaceId).map((entry) => ({ ...entry }));
  }
}
