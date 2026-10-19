import type { Entitlements } from './entitlements.js';
import { AppError } from './errors.js';
import type { WorkspaceDirectory } from './workspaces.js';

export interface Project {
  id: string;
  workspaceId: string;
  name: string;
  archived: boolean;
  createdAt: string;
}

const NAME_MAX = 60;

/** A workspace's projects. Archived projects are kept, and do not count against the workspace's limit. */
export class ProjectService {
  private readonly projects = new Map<string, Project>();
  private sequence = 0;

  constructor(
    private readonly workspaces: WorkspaceDirectory,
    private readonly entitlements: Entitlements,
    private readonly clock: () => Date,
  ) {}

  create(workspaceId: string, name: string): Project {
    this.workspaces.get(workspaceId);
    const label = name.trim();
    if (label === '' || label.length > NAME_MAX) {
      throw new AppError('invalid_input', `a project name is 1 to ${String(NAME_MAX)} characters`);
    }
    this.refuseTaken(workspaceId, label);
    this.entitlements.requireRoom(workspaceId, 'projects', this.used(workspaceId));
    this.sequence += 1;
    const project: Project = {
      id: `p${String(this.sequence)}`,
      workspaceId,
      name: label,
      archived: false,
      createdAt: this.clock().toISOString(),
    };
    this.projects.set(project.id, project);
    return { ...project };
  }

  archive(projectId: string): Project {
    const project = this.require(projectId);
    project.archived = true;
    return { ...project };
  }

  /** Brings an archived project back, so it counts against the limit again. */
  restore(projectId: string): Project {
    const project = this.require(projectId);
    if (project.archived) {
      this.refuseTaken(project.workspaceId, project.name);
      this.entitlements.requireRoom(project.workspaceId, 'projects', this.used(project.workspaceId));
      project.archived = false;
    }
    return { ...project };
  }

  /** A workspace's projects, oldest first: those not archived, or the archived ones. */
  list(workspaceId: string, archived = false): Project[] {
    return [...this.projects.values()]
      .filter((project) => project.workspaceId === workspaceId && project.archived === archived)
      .map((project) => ({ ...project }));
  }

  /** How many projects count against the workspace's limit. */
  used(workspaceId: string): number {
    return this.list(workspaceId).length;
  }

  private refuseTaken(workspaceId: string, name: string): void {
    if (this.list(workspaceId).some((project) => project.name === name)) {
      throw new AppError('duplicate', `${workspaceId} already has a project named "${name}"`);
    }
  }

  private require(projectId: string): Project {
    const project = this.projects.get(projectId);
    if (project === undefined) {
      throw new AppError('not_found', `no project ${projectId}`);
    }
    return project;
  }
}
