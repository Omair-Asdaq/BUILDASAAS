import { DAY_MS } from './clock.js';
import type { Context } from './context.js';
import { TrackerError, notFound, requireText } from './errors.js';
import { byName } from './model.js';
import type { Project, Workspace } from './model.js';

const NAME_MAX = 80;
/** How long a deleted project can be restored: 30 × 24 hours, inclusive. */
const RESTORE_WINDOW_MS = 30 * DAY_MS;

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
      deletedAt: null,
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

  /** The workspace's projects that are not deleted, by name. */
  list(workspaceId: string): Project[] {
    return this.ctx.store
      .liveProjectsOf(workspaceId)
      .map((project) => ({ ...project }))
      .sort(byName);
  }

  /**
   * Deletes the project, and with it everything in it. Nothing is removed: the project is marked, and its tasks,
   * comments and attachments are hidden with it until it is restored or purged.
   */
  delete(projectId: string, actor: string): void {
    const project = this.require(projectId);
    project.deletedAt = this.ctx.clock.now();
    this.ctx.audit.record(project.deletedAt, actor, 'project.deleted', project.id, project.name);
  }

  /** Brings a deleted project back, with everything in it, up to 30 days after it was deleted. */
  restore(projectId: string, actor: string): Project {
    const project = this.ctx.store.projects.get(projectId);
    if (project === undefined) {
      throw notFound('project', projectId);
    }
    if (project.deletedAt === null) {
      throw new TrackerError('not_deleted', `project ${projectId} is not deleted`);
    }
    const now = this.ctx.clock.now();
    if (now.getTime() - project.deletedAt.getTime() > RESTORE_WINDOW_MS) {
      throw new TrackerError(
        'restore_window_closed',
        `project ${projectId} was deleted more than 30 days ago`,
      );
    }
    this.assertNameFree(project.workspaceId, project.name, project.id);
    project.deletedAt = null;
    this.ctx.audit.record(now, actor, 'project.restored', project.id, project.name);
    return { ...project };
  }

  /**
   * Removes for good every project deleted more than 30 days ago, with everything in it and its files, and
   * returns their ids sorted. The audit log keeps every entry about them (the README's first rule): the purge is
   * recorded, not hidden.
   */
  purgeDeleted(actor: string): string[] {
    const now = this.ctx.clock.now();
    const { store, blobs } = this.ctx;
    const due = [...store.projects.values()]
      .filter(
        (project) =>
          project.deletedAt !== null && now.getTime() - project.deletedAt.getTime() > RESTORE_WINDOW_MS,
      )
      .map((project) => project.id)
      .sort();
    for (const projectId of due) {
      for (const task of store.tasksOf(projectId)) {
        for (const attachment of store.attachmentsOf(task.id)) {
          blobs.delete(attachment.blobKey);
          store.attachments.delete(attachment.id);
        }
        for (const comment of store.commentsOf(task.id)) {
          store.comments.delete(comment.id);
        }
        store.tasks.delete(task.id);
      }
      store.projects.delete(projectId);
      this.ctx.audit.record(now, actor, 'project.purged', projectId);
    }
    return due;
  }

  /** Names are unique among a workspace's projects that are not deleted, ignoring case. */
  private assertNameFree(workspaceId: string, name: string, except?: string): void {
    const taken = this.list(workspaceId).some(
      (project) => project.id !== except && project.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) {
      throw new TrackerError('duplicate', `a project named "${name}" already exists`);
    }
  }

  private require(projectId: string): Project {
    const project = this.ctx.store.liveProject(projectId);
    if (project === undefined) {
      throw notFound('project', projectId);
    }
    return project;
  }
}
