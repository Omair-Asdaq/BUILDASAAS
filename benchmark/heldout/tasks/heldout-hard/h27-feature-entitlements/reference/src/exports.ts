import type { Entitlements } from './entitlements.js';
import type { Member, MemberService } from './members.js';
import type { Project, ProjectService } from './projects.js';
import type { Workspace, WorkspaceDirectory } from './workspaces.js';

/** Everything a workspace holds, as its owner downloads it. */
export interface WorkspaceExport {
  workspace: Workspace;
  projects: Project[];
  members: Member[];
  exportedAt: string;
}

export class ExportService {
  constructor(
    private readonly workspaces: WorkspaceDirectory,
    private readonly entitlements: Entitlements,
    private readonly projects: ProjectService,
    private readonly members: MemberService,
    private readonly clock: () => Date,
  ) {}

  /** The workspace's data, archived projects included, for a workspace entitled to data export. */
  exportAll(workspaceId: string): WorkspaceExport {
    const workspace = this.workspaces.get(workspaceId);
    this.entitlements.require(workspaceId, 'data_export');
    return {
      workspace,
      projects: [...this.projects.list(workspaceId), ...this.projects.list(workspaceId, true)],
      members: this.members.list(workspaceId),
      exportedAt: this.clock().toISOString(),
    };
  }
}
