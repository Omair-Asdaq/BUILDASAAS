import { AppError } from './errors.js';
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
    private readonly projects: ProjectService,
    private readonly members: MemberService,
    private readonly clock: () => Date,
  ) {}

  /** The workspace's data, archived projects included. Data export comes with the business plan. */
  exportAll(workspaceId: string): WorkspaceExport {
    const workspace = this.workspaces.get(workspaceId);
    if (workspace.planId !== 'business') {
      throw new AppError('forbidden', 'data export comes with the business plan');
    }
    return {
      workspace,
      projects: [...this.projects.list(workspaceId), ...this.projects.list(workspaceId, true)],
      members: this.members.list(workspaceId),
      exportedAt: this.clock().toISOString(),
    };
  }
}
