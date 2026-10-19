import type { Context } from './context.js';
import { TrackerError, notFound, requireText } from './errors.js';
import type { Comment, Task } from './model.js';

const TITLE_MAX = 200;
const AUTHOR_MAX = 80;
const BODY_MAX = 2_000;

export class TaskService {
  constructor(private readonly ctx: Context) {}

  add(projectId: string, title: string, actor: string): Task {
    if (this.ctx.store.liveProject(projectId) === undefined) {
      throw notFound('project', projectId);
    }
    const task: Task = {
      id: this.ctx.ids.next('task'),
      projectId,
      title: requireText(title, 'a task title', TITLE_MAX),
      done: false,
      createdAt: this.ctx.clock.now(),
    };
    this.ctx.store.tasks.set(task.id, task);
    this.ctx.audit.record(task.createdAt, actor, 'task.added', task.id, projectId);
    return { ...task };
  }

  complete(taskId: string, actor: string): Task {
    const task = this.require(taskId);
    if (task.done) {
      throw new TrackerError('task_completed', `task ${taskId} is already done`);
    }
    task.done = true;
    this.ctx.audit.record(this.ctx.clock.now(), actor, 'task.completed', task.id);
    return { ...task };
  }

  get(taskId: string): Task {
    return { ...this.require(taskId) };
  }

  /** The project's tasks, in the order they were added. */
  list(projectId: string): Task[] {
    if (this.ctx.store.liveProject(projectId) === undefined) {
      throw notFound('project', projectId);
    }
    return this.ctx.store.tasksOf(projectId).map((task) => ({ ...task }));
  }

  comment(taskId: string, author: string, body: string): Comment {
    this.require(taskId);
    const comment: Comment = {
      id: this.ctx.ids.next('cmt'),
      taskId,
      author: requireText(author, 'an author', AUTHOR_MAX),
      body: requireText(body, 'a comment', BODY_MAX),
      at: this.ctx.clock.now(),
    };
    this.ctx.store.comments.set(comment.id, comment);
    this.ctx.audit.record(comment.at, comment.author, 'comment.added', comment.id, taskId);
    return { ...comment };
  }

  /** The task's comments, oldest first. */
  comments(taskId: string): Comment[] {
    this.require(taskId);
    return this.ctx.store.commentsOf(taskId).map((comment) => ({ ...comment }));
  }

  /** A task whose project is not deleted. */
  private require(taskId: string): Task {
    const task = this.ctx.store.liveTask(taskId);
    if (task === undefined) {
      throw notFound('task', taskId);
    }
    return task;
  }
}
