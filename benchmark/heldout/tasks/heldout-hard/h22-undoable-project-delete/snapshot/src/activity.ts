import type { AuditEntry } from './audit.js';
import type { Context } from './context.js';
import { notFound } from './errors.js';

export interface ActivityItem {
  at: string;
  actor: string;
  summary: string;
}

/** What each recorded action reads as in the feed. Actions not named here are not shown. */
const VERBS: Readonly<Record<string, string>> = {
  'project.created': 'created project',
  'project.renamed': 'renamed project',
  'project.deleted': 'deleted project',
  'task.added': 'added task',
  'task.completed': 'completed task',
  'comment.added': 'commented on task',
  'attachment.added': 'attached a file to task',
};

/** The project an entry's target belongs to, or `null` when the target is not in the store. */
function projectOf(ctx: Context, entry: AuditEntry): string | null {
  const { store } = ctx;
  if (store.projects.has(entry.target)) {
    return entry.target;
  }
  const taskId =
    store.tasks.get(entry.target)?.id ??
    store.comments.get(entry.target)?.taskId ??
    store.attachments.get(entry.target)?.taskId;
  return taskId === undefined ? null : (store.tasks.get(taskId)?.projectId ?? null);
}

/** How a target is named in the feed: a project's name or a task's title, quoted. */
function nameOf(ctx: Context, entry: AuditEntry): string {
  const { store } = ctx;
  const project = store.projects.get(entry.target);
  if (project !== undefined) {
    return `"${project.name}"`;
  }
  const taskId =
    store.tasks.get(entry.target)?.id ??
    store.comments.get(entry.target)?.taskId ??
    store.attachments.get(entry.target)?.taskId;
  const task = taskId === undefined ? undefined : store.tasks.get(taskId);
  return task === undefined ? entry.target : `"${task.title}"`;
}

/** A workspace's recent changes, newest first, in words: at most `limit` of them. */
export function activityFeed(ctx: Context, workspaceId: string, limit = 20): ActivityItem[] {
  if (!ctx.store.workspaces.has(workspaceId)) {
    throw notFound('workspace', workspaceId);
  }
  const items: ActivityItem[] = [];
  for (const entry of ctx.audit.entries().reverse()) {
    const verb = VERBS[entry.action];
    const projectId = projectOf(ctx, entry);
    if (verb === undefined || projectId === null) {
      continue;
    }
    if (ctx.store.projects.get(projectId)?.workspaceId !== workspaceId) {
      continue;
    }
    items.push({ at: entry.at, actor: entry.actor, summary: `${entry.actor} ${verb} ${nameOf(ctx, entry)}` });
    if (items.length >= limit) {
      break;
    }
  }
  return items;
}

export interface ProjectSummary {
  tasks: number;
  done: number;
  comments: number;
  attachments: number;
  /** The size of every attached file, together. */
  bytes: number;
}

/** How much is in a project: its tasks, how many are done, and the comments and files on them. */
export function projectSummary(ctx: Context, projectId: string): ProjectSummary {
  if (!ctx.store.projects.has(projectId)) {
    throw notFound('project', projectId);
  }
  const tasks = ctx.store.tasksOf(projectId);
  const summary: ProjectSummary = { tasks: tasks.length, done: 0, comments: 0, attachments: 0, bytes: 0 };
  for (const task of tasks) {
    if (task.done) {
      summary.done += 1;
    }
    summary.comments += ctx.store.commentsOf(task.id).length;
    for (const attachment of ctx.store.attachmentsOf(task.id)) {
      summary.attachments += 1;
      summary.bytes += attachment.size;
    }
  }
  return summary;
}
