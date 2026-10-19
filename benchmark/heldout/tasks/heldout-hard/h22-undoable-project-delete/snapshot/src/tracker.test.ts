import { describe, expect, it } from 'vitest';

import { activityFeed, projectSummary } from './activity.js';
import { AttachmentService } from './attachments.js';
import { ManualClock } from './clock.js';
import { createContext } from './context.js';
import { TrackerError } from './errors.js';
import { Ids } from './ids.js';
import { ProjectService } from './projects.js';
import { search } from './search.js';
import { TaskService } from './tasks.js';

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof TrackerError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a TrackerError');
}

function tracker() {
  const clock = new ManualClock(new Date('2026-05-01T09:00:00.000Z'));
  const ctx = createContext(clock);
  const projects = new ProjectService(ctx);
  const tasks = new TaskService(ctx);
  const attachments = new AttachmentService(ctx);
  const ws = projects.createWorkspace('Acme', 'ada');
  const site = projects.create(ws.id, 'Website', 'ada');
  const hero = tasks.add(site.id, 'Design the hero banner', 'ada');
  return { clock, ctx, projects, tasks, attachments, ws, site, hero };
}

describe('projects', () => {
  it('creates a project in a workspace, with a trimmed name', () => {
    const t = tracker();
    const app = t.projects.create(t.ws.id, '  Mobile app ', 'grace');
    expect(app).toMatchObject({ id: 'prj-2', workspaceId: t.ws.id, name: 'Mobile app' });
    expect(t.projects.get(app.id)).toMatchObject({ name: 'Mobile app' });
  });

  it('refuses an unknown workspace, an empty name and a name already taken', () => {
    const t = tracker();
    expect(code(() => t.projects.create('ws-9', 'Docs', 'ada'))).toBe('not_found');
    expect(code(() => t.projects.create(t.ws.id, '   ', 'ada'))).toBe('invalid_input');
    expect(code(() => t.projects.create(t.ws.id, 'WEBSITE', 'ada'))).toBe('duplicate');
    expect(t.projects.list(t.ws.id)).toHaveLength(1);
  });

  it('renames a project, never onto another project’s name', () => {
    const t = tracker();
    t.projects.create(t.ws.id, 'Docs', 'ada');
    expect(t.projects.rename(t.site.id, 'Marketing site', 'ada').name).toBe('Marketing site');
    expect(code(() => t.projects.rename(t.site.id, 'docs', 'ada'))).toBe('duplicate');
    expect(t.ctx.audit.forTarget(t.site.id).map((entry) => entry.action)).toEqual([
      'project.created',
      'project.renamed',
    ]);
  });

  it('lists a workspace’s projects by name, ignoring case', () => {
    const t = tracker();
    t.projects.create(t.ws.id, 'api', 'ada');
    t.projects.create(t.ws.id, 'Billing', 'ada');
    expect(t.projects.list(t.ws.id).map((project) => project.name)).toEqual(['api', 'Billing', 'Website']);
  });

  it('removes a deleted project from listings and lookups, and records the delete', () => {
    const t = tracker();
    const file = t.attachments.attach(t.hero.id, 'brief.txt', 'the brief', 'ada');
    t.projects.delete(t.site.id, 'ada');
    expect(t.projects.list(t.ws.id)).toEqual([]);
    expect(code(() => t.projects.get(t.site.id))).toBe('not_found');
    expect(code(() => t.tasks.get(t.hero.id))).toBe('not_found');
    expect(code(() => t.attachments.content(file.id))).toBe('not_found');
    expect(t.ctx.audit.forTarget(t.site.id).at(-1)).toMatchObject({
      action: 'project.deleted',
      actor: 'ada',
    });
  });
});

describe('tasks and comments', () => {
  it('adds tasks in order and completes one once', () => {
    const t = tracker();
    const footer = t.tasks.add(t.site.id, 'Fix the footer links', 'ada');
    expect(t.tasks.complete(footer.id, 'ada').done).toBe(true);
    expect(code(() => t.tasks.complete(footer.id, 'ada'))).toBe('task_completed');
    expect(t.tasks.list(t.site.id).map((task) => [task.title, task.done])).toEqual([
      ['Design the hero banner', false],
      ['Fix the footer links', true],
    ]);
  });

  it('refuses a task for an unknown project or with an empty title', () => {
    const t = tracker();
    expect(code(() => t.tasks.add('prj-9', 'Anything', 'ada'))).toBe('not_found');
    expect(code(() => t.tasks.add(t.site.id, '', 'ada'))).toBe('invalid_input');
    expect(code(() => t.tasks.list('prj-9'))).toBe('not_found');
  });

  it('keeps a task’s comments oldest first, and returns copies', () => {
    const t = tracker();
    t.tasks.comment(t.hero.id, 'grace', 'Banner copy is in the brief');
    t.clock.advance(60_000);
    t.tasks.comment(t.hero.id, 'ada', 'Thanks');
    const comments = t.tasks.comments(t.hero.id);
    expect(comments.map((comment) => comment.author)).toEqual(['grace', 'ada']);
    expect(code(() => t.tasks.comment(t.hero.id, 'ada', ' '))).toBe('invalid_input');
    const listed = t.tasks.list(t.site.id);
    listed[0]!.title = 'changed';
    expect(t.tasks.get(t.hero.id).title).toBe('Design the hero banner');
  });
});

describe('attachments', () => {
  it('attaches a file to a task and reads its content back', () => {
    const t = tracker();
    const file = t.attachments.attach(t.hero.id, 'banner.svg', '<svg/>', 'ada');
    expect(file).toMatchObject({ name: 'banner.svg', size: 6 });
    expect(t.attachments.list(t.hero.id).map((entry) => entry.id)).toEqual([file.id]);
    expect(t.attachments.content(file.id)).toBe('<svg/>');
    expect(code(() => t.attachments.attach('task-9', 'x.txt', 'x', 'ada'))).toBe('not_found');
    expect(code(() => t.attachments.attach(t.hero.id, 'big.txt', 'x'.repeat(100_001), 'ada'))).toBe(
      'invalid_input',
    );
  });
});

describe('search', () => {
  it('finds projects, then tasks, then comments, within one workspace and ignoring case', () => {
    const t = tracker();
    t.tasks.comment(t.hero.id, 'grace', 'The BANNER needs a darker blue');
    const other = t.projects.createWorkspace('Other', 'ada');
    const banners = t.projects.create(other.id, 'Banners', 'ada');
    t.tasks.add(banners.id, 'Banner sizes', 'ada');
    expect(search(t.ctx.store, t.ws.id, 'banner').map((hit) => hit.kind)).toEqual(['task', 'comment']);
    expect(search(t.ctx.store, other.id, 'BANNER').map((hit) => hit.kind)).toEqual(['project', 'task']);
    expect(code(() => search(t.ctx.store, t.ws.id, ' b '))).toBe('invalid_input');
  });
});

describe('audit and ids', () => {
  it('numbers audit entries without gaps and never hands out its own records', () => {
    const t = tracker();
    const entries = t.ctx.audit.entries();
    expect(entries.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    expect(entries.map((entry) => entry.action)).toEqual([
      'workspace.created',
      'project.created',
      'task.added',
    ]);
    entries[0]!.action = 'tampered';
    expect(t.ctx.audit.entries()[0]?.action).toBe('workspace.created');
    expect(entries[2]?.at).toBe('2026-05-01T09:00:00.000Z');
  });

  it('numbers ids per kind', () => {
    const ids = new Ids();
    expect([ids.next('prj'), ids.next('task'), ids.next('prj')]).toEqual(['prj-1', 'task-1', 'prj-2']);
  });
});

describe('activity', () => {
  it('tells a workspace’s recent changes newest first, in words', () => {
    const t = tracker();
    t.tasks.comment(t.hero.id, 'grace', 'Looks good');
    t.tasks.complete(t.hero.id, 'ada');
    expect(activityFeed(t.ctx, t.ws.id, 3).map((item) => item.summary)).toEqual([
      'ada completed task "Design the hero banner"',
      'grace commented on task "Design the hero banner"',
      'ada added task "Design the hero banner"',
    ]);
    expect(activityFeed(t.ctx, t.ws.id).at(-1)?.summary).toBe('ada created project "Website"');
    expect(code(() => activityFeed(t.ctx, 'ws-9'))).toBe('not_found');
  });

  it('sums up what is in a project', () => {
    const t = tracker();
    const footer = t.tasks.add(t.site.id, 'Fix the footer links', 'ada');
    t.tasks.complete(footer.id, 'ada');
    t.tasks.comment(t.hero.id, 'grace', 'Banner copy is in the brief');
    t.attachments.attach(t.hero.id, 'a.txt', 'abc', 'ada');
    t.attachments.attach(footer.id, 'b.txt', 'defgh', 'ada');
    expect(projectSummary(t.ctx, t.site.id)).toEqual({
      tasks: 2,
      done: 1,
      comments: 1,
      attachments: 2,
      bytes: 8,
    });
    expect(code(() => projectSummary(t.ctx, 'prj-9'))).toBe('not_found');
  });
});
