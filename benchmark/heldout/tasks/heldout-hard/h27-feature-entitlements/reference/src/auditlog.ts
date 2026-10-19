import type { Entitlements } from './entitlements.js';
import type { WorkspaceDirectory } from './workspaces.js';

export interface AuditEntry {
  workspaceId: string;
  at: string;
  actor: string;
  action: string;
  target: string;
}

/** What was done in each workspace. Recorded on every plan; read by workspaces entitled to the audit log. */
export class AuditLog {
  private readonly entries: AuditEntry[] = [];

  constructor(
    private readonly workspaces: WorkspaceDirectory,
    private readonly clock: () => Date,
    private readonly entitlements: Entitlements,
  ) {}

  record(workspaceId: string, actor: string, action: string, target: string): void {
    this.entries.push({ workspaceId, at: this.clock().toISOString(), actor, action, target });
  }

  /** A workspace's entries, oldest first. */
  read(workspaceId: string): AuditEntry[] {
    this.workspaces.get(workspaceId);
    this.entitlements.require(workspaceId, 'audit_log');
    return this.entries.filter((entry) => entry.workspaceId === workspaceId).map((entry) => ({ ...entry }));
  }
}
