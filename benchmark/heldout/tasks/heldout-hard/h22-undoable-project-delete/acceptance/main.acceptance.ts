// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { AttachmentService } from '../snapshot/src/attachments.js';
import { ManualClock } from '../snapshot/src/clock.js';
import { createContext } from '../snapshot/src/context.js';
import { TrackerError } from '../snapshot/src/errors.js';
import { ProjectService } from '../snapshot/src/projects.js';
import { search } from '../snapshot/src/search.js';
import { TaskService } from '../snapshot/src/tasks.js';

// The change under test is new API; it is reached through a loose view.
type Undoable = ProjectService & {
  restore(projectId: string, actor: string): { id: string; name: string };
  purgeDeleted(actor: string): string[];
};

function tracker() {
  const clock = new ManualClock(new Date('2026-05-01T09:00:00.000Z'));
  const ctx = createContext(clock);
  const projects = new ProjectService(ctx) as Undoable;
  const tasks = new TaskService(ctx);
  const attachments = new AttachmentService(ctx);
  const ws = projects.createWorkspace('Acme', 'ada');
  const site = projects.create(ws.id, 'Website', 'ada');
  const app = projects.create(ws.id, 'Mobile app', 'ada');
  const hero = tasks.add(site.id, 'Design the hero banner', 'ada');
  const footer = tasks.add(site.id, 'Fix the footer links', 'ada');
  const login = tasks.add(app.id, 'Login screen', 'ada');
  const note = tasks.comment(hero.id, 'grace', 'Banner copy is in the brief');
  const file = attachments.attach(hero.id, 'banner.svg', '<svg>banner</svg>', 'ada');
  return { clock, ctx, projects, tasks, attachments, ws, site, app, hero, footer, login, note, file };
}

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

describe('deleting a project', () => {
  it('hides the project and everything in it from listings, lookups and search', () => {
    const t = tracker();
    t.projects.delete(t.site.id, 'ada');
    expect(t.projects.list(t.ws.id).map((project) => project.name)).toEqual(['Mobile app']);
    expect(code(() => t.projects.get(t.site.id))).toBe('not_found');
    expect(code(() => t.tasks.list(t.site.id))).toBe('not_found');
    expect(code(() => t.tasks.get(t.hero.id))).toBe('not_found');
    expect(code(() => t.tasks.comments(t.hero.id))).toBe('not_found');
    expect(code(() => t.attachments.list(t.hero.id))).toBe('not_found');
    expect(code(() => t.attachments.content(t.file.id))).toBe('not_found');
    expect(search(t.ctx.store, t.ws.id, 'banner')).toEqual([]);
    expect(search(t.ctx.store, t.ws.id, 'login').map((hit) => hit.id)).toEqual([t.login.id]);
  });

  it('refuses every change to a deleted project or anything in it', () => {
    const t = tracker();
    t.projects.delete(t.site.id, 'ada');
    expect(code(() => t.tasks.add(t.site.id, 'New task', 'ada'))).toBe('not_found');
    expect(code(() => t.tasks.complete(t.footer.id, 'ada'))).toBe('not_found');
    expect(code(() => t.tasks.comment(t.hero.id, 'ada', 'Still here?'))).toBe('not_found');
    expect(code(() => t.attachments.attach(t.hero.id, 'x.txt', 'x', 'ada'))).toBe('not_found');
    expect(code(() => t.projects.rename(t.site.id, 'Site', 'ada'))).toBe('not_found');
    expect(code(() => t.projects.delete(t.site.id, 'ada'))).toBe('not_found');
  });

  it('restores a deleted project with everything in it, exactly as it was, up to 30 days later', () => {
    const t = tracker();
    t.tasks.complete(t.footer.id, 'ada');
    t.projects.delete(t.site.id, 'ada');
    t.clock.advanceDays(30);
    expect(t.projects.restore(t.site.id, 'grace')).toMatchObject({ id: t.site.id, name: 'Website' });
    expect(t.tasks.list(t.site.id).map((task) => [task.id, task.done])).toEqual([
      [t.hero.id, false],
      [t.footer.id, true],
    ]);
    expect(t.tasks.comments(t.hero.id).map((comment) => comment.body)).toEqual([
      'Banner copy is in the brief',
    ]);
    expect(t.attachments.content(t.file.id)).toBe('<svg>banner</svg>');
    expect(search(t.ctx.store, t.ws.id, 'banner').map((hit) => hit.kind)).toEqual(['task', 'comment']);
    expect(t.projects.list(t.ws.id).map((project) => project.name)).toEqual(['Mobile app', 'Website']);
  });

  it('refuses a restore after 30 days, of a project that is not deleted, and of one that never was', () => {
    const t = tracker();
    t.projects.delete(t.site.id, 'ada');
    t.clock.advanceDays(30);
    t.clock.advance(1);
    expect(code(() => t.projects.restore(t.site.id, 'ada'))).toBe('restore_window_closed');
    expect(code(() => t.projects.restore(t.app.id, 'ada'))).toBe('not_deleted');
    expect(code(() => t.projects.restore('prj-99', 'ada'))).toBe('not_found');
  });

  it('lets a new project take a deleted one’s name, and then refuses to restore over it', () => {
    const t = tracker();
    t.projects.delete(t.site.id, 'ada');
    expect(t.projects.create(t.ws.id, 'Website', 'ada').name).toBe('Website');
    expect(code(() => t.projects.restore(t.site.id, 'ada'))).toBe('duplicate');
    expect(code(() => t.projects.get(t.site.id))).toBe('not_found');
  });
});

describe('purging deleted projects', () => {
  it('removes for good the projects deleted more than 30 days ago, with everything in them', () => {
    const t = tracker();
    t.projects.delete(t.site.id, 'ada');
    t.clock.advanceDays(10);
    t.projects.delete(t.app.id, 'ada');
    t.clock.advanceDays(21);
    expect(t.projects.purgeDeleted('ops')).toEqual([t.site.id]);
    expect(t.ctx.store.projects.has(t.site.id)).toBe(false);
    expect(t.ctx.store.tasks.has(t.hero.id)).toBe(false);
    expect(t.ctx.store.tasks.has(t.footer.id)).toBe(false);
    expect(t.ctx.store.comments.has(t.note.id)).toBe(false);
    expect(t.ctx.store.attachments.has(t.file.id)).toBe(false);
    expect(t.ctx.blobs.has(t.file.blobKey)).toBe(false);
    expect(code(() => t.projects.restore(t.site.id, 'ada'))).toBe('not_found');
    expect(t.projects.restore(t.app.id, 'ada').name).toBe('Mobile app');
    t.clock.advanceDays(40);
    expect(t.projects.purgeDeleted('ops')).toEqual([]);
  });

  it('keeps a deleted project’s files while it can still be restored', () => {
    const t = tracker();
    t.projects.delete(t.site.id, 'ada');
    t.clock.advanceDays(29);
    expect(t.projects.purgeDeleted('ops')).toEqual([]);
    expect(t.ctx.blobs.has(t.file.blobKey)).toBe(true);
    expect(t.ctx.store.tasks.has(t.hero.id)).toBe(true);
  });

  it('records deleting, restoring and purging, and keeps every audit entry about a purged project', () => {
    const t = tracker();
    t.projects.delete(t.site.id, 'ada');
    t.projects.restore(t.site.id, 'grace');
    t.projects.delete(t.site.id, 'ada');
    t.clock.advanceDays(31);
    expect(t.projects.purgeDeleted('ops')).toEqual([t.site.id]);
    expect(t.ctx.audit.forTarget(t.site.id).map((entry) => [entry.action, entry.actor])).toEqual([
      ['project.created', 'ada'],
      ['project.deleted', 'ada'],
      ['project.restored', 'grace'],
      ['project.deleted', 'ada'],
      ['project.purged', 'ops'],
    ]);
    expect(t.ctx.audit.forTarget(t.hero.id).map((entry) => entry.action)).toEqual(['task.added']);
    expect(t.ctx.audit.forTarget(t.note.id).map((entry) => entry.action)).toEqual(['comment.added']);
    const seqs = t.ctx.audit.entries().map((entry) => entry.seq);
    expect(seqs).toEqual(seqs.map((_, index) => index + 1));
  });
});
