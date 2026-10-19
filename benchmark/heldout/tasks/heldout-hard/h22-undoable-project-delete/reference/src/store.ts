import type { Attachment, Comment, Project, Task, Workspace } from './model.js';

/** The tracker's records, in memory, in the order they were added. The services own every rule. */
export class Store {
  readonly workspaces = new Map<string, Workspace>();
  readonly projects = new Map<string, Project>();
  readonly tasks = new Map<string, Task>();
  readonly comments = new Map<string, Comment>();
  readonly attachments = new Map<string, Attachment>();

  projectsOf(workspaceId: string): Project[] {
    return [...this.projects.values()].filter((project) => project.workspaceId === workspaceId);
  }

  tasksOf(projectId: string): Task[] {
    return [...this.tasks.values()].filter((task) => task.projectId === projectId);
  }

  commentsOf(taskId: string): Comment[] {
    return [...this.comments.values()].filter((comment) => comment.taskId === taskId);
  }

  attachmentsOf(taskId: string): Attachment[] {
    return [...this.attachments.values()].filter((attachment) => attachment.taskId === taskId);
  }

  /** The project, unless it does not exist or is deleted. */
  liveProject(projectId: string): Project | undefined {
    const project = this.projects.get(projectId);
    return project !== undefined && project.deletedAt === null ? project : undefined;
  }

  /** The task, unless it does not exist or its project is deleted. */
  liveTask(taskId: string): Task | undefined {
    const task = this.tasks.get(taskId);
    return task !== undefined && this.liveProject(task.projectId) !== undefined ? task : undefined;
  }

  /** The workspace's projects that are not deleted. */
  liveProjectsOf(workspaceId: string): Project[] {
    return this.projectsOf(workspaceId).filter((project) => project.deletedAt === null);
  }
}
