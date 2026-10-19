import type { Context } from './context.js';
import { TrackerError, notFound, requireText } from './errors.js';
import { byName } from './model.js';
import type { Project, Workspace } from './model.js';

const NAME_MAX = 80;

export class ProjectService {
  constructor(private readonly ctx: Context) {}

  createWorkspace(name: string, actor: string): Workspace {
    const workspace: Workspace = {
      id: this.ctx.ids.next('ws'),
      name: requireText(name, 'a workspace name', NAME_MAX),
    };
    this.ctx.store.workspaces.set(workspace.id, workspace);
    this.ctx.audit.record(this.ctx.clock.now(), actor, 'workspace.created', workspace.id, workspace.name);
    return { ...workspace };
  }

  create(workspaceId: string, name: string, actor: string): Project {
    if (!this.ctx.store.workspaces.has(workspaceId)) {
      throw notFound('workspace', workspaceId);
    }
    const trimmed = requireText(name, 'a project name', NAME_MAX);
    this.assertNameFree(workspaceId, trimmed);
    const project: Project = {
      id: this.ctx.ids.next('prj'),
      workspaceId,
      name: trimmed,
      createdAt: this.ctx.clock.now(),
    };
    this.ctx.store.projects.set(project.id, project);
    this.ctx.audit.record(project.createdAt, actor, 'project.created', project.id, trimmed);
    return { ...project };
  }

  rename(projectId: string, name: string, actor: string): Project {
    const project = this.require(projectId);
    const trimmed = requireText(name, 'a project name', NAME_MAX);
    this.assertNameFree(project.workspaceId, trimmed, project.id);
    project.name = trimmed;
    this.ctx.audit.record(this.ctx.clock.now(), actor, 'project.renamed', project.id, trimmed);
    return { ...project };
  }

  get(projectId: string): Project {
    return { ...this.require(projectId) };
  }

  /** The workspace's projects, by name. */
  list(workspaceId: string): Project[] {
    return this.ctx.store
      .projectsOf(workspaceId)
      .map((project) => ({ ...project }))
      .sort(byName);
  }

  /** Removes the project and everything in it: its tasks, their comments, their attachments and files. */
  delete(projectId: string, actor: string): void {
    const project = this.require(projectId);
    const { store, blobs } = this.ctx;
    for (const task of store.tasksOf(project.id)) {
      for (const attachment of store.attachmentsOf(task.id)) {
        blobs.delete(attachment.blobKey);
        store.attachments.delete(attachment.id);
      }
      for (const comment of store.commentsOf(task.id)) {
        store.comments.delete(comment.id);
      }
      store.tasks.delete(task.id);
    }
    store.projects.delete(project.id);
    this.ctx.audit.record(this.ctx.clock.now(), actor, 'project.deleted', project.id, project.name);
  }

  /** Names are unique in a workspace, ignoring case. */
  private assertNameFree(workspaceId: string, name: string, except?: string): void {
    const taken = this.list(workspaceId).some(
      (project) => project.id !== except && project.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) {
      throw new TrackerError('duplicate', `a project named "${name}" already exists`);
    }
  }

  private require(projectId: string): Project {
    const project = this.ctx.store.projects.get(projectId);
    if (project === undefined) {
      throw notFound('project', projectId);
    }
    return project;
  }
}
