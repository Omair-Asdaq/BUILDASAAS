import { describe, expect, it } from 'vitest';

import { createApp } from './app.js';
import { AppError } from './errors.js';

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected an AppError');
}

function setup() {
  const now = { at: '2026-10-19T12:00:00.000Z' };
  return { now, app: createApp(() => new Date(now.at)) };
}

describe('plans and workspaces', () => {
  it('sells three plans, and stops selling a retired one', () => {
    const { app } = setup();
    expect(app.catalog.list().map((plan) => plan.id)).toEqual(['business', 'free', 'team']);
    expect(app.catalog.get('team').limits).toEqual({ projects: 20, seats: 10 });
    app.catalog.retire('team');
    expect(app.catalog.find('team')).toBeNull();
    expect(code(() => app.catalog.retire('team'))).toBe('not_found');
  });

  it('creates a workspace with its owner, and nothing when it cannot', () => {
    const { app } = setup();
    expect(app.createWorkspace('acme', ' Acme ', 'Ada@Acme.test')).toMatchObject({ id: 'acme', name: 'Acme', planId: 'free' });
    expect(app.members.list('acme')).toMatchObject([{ email: 'ada@acme.test', role: 'owner' }]);
    expect(code(() => app.createWorkspace('acme', 'Acme', 'ada@acme.test'))).toBe('duplicate');
    expect(code(() => app.createWorkspace('bolt', 'Bolt', 'not-an-email'))).toBe('invalid_input');
    expect(code(() => app.createWorkspace('bolt', 'Bolt', 'bo@bolt.test', 'gold'))).toBe('not_found');
    expect(code(() => app.createWorkspace('Bolt', 'Bolt', 'bo@bolt.test'))).toBe('invalid_input');
    expect(app.workspaces.list().map((workspace) => workspace.id)).toEqual(['acme']);
  });
});

describe('projects', () => {
  it('stop at the plan’s limit; archiving makes room, and restoring takes it again', () => {
    const { app } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test');
    const [first] = ['One', 'Two', 'Three'].map((name) => app.projects.create('acme', name));
    expect(code(() => app.projects.create('acme', 'Four'))).toBe('limit_reached');
    app.projects.archive(first?.id ?? '');
    expect(app.projects.create('acme', 'Four').name).toBe('Four');
    expect(code(() => app.projects.restore(first?.id ?? ''))).toBe('limit_reached');
    expect(app.projects.list('acme', true).map((project) => project.name)).toEqual(['One']);
  });

  it('refuse a name already in use, and an empty one', () => {
    const { app } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test', 'team');
    app.projects.create('acme', 'Apollo');
    expect(code(() => app.projects.create('acme', ' Apollo '))).toBe('duplicate');
    expect(code(() => app.projects.create('acme', ' '))).toBe('invalid_input');
    expect(code(() => app.projects.create('nope', 'Apollo'))).toBe('not_found');
  });
});

describe('members', () => {
  it('take seats with pending invitations, and give them back when one is cancelled', () => {
    const { app } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test');
    const invite = app.members.invite('acme', 'bo@acme.test');
    expect(code(() => app.members.invite('acme', 'cy@acme.test'))).toBe('limit_reached');
    expect(code(() => app.members.invite('acme', 'BO@acme.test'))).toBe('duplicate');
    app.members.cancel(invite.id);
    const second = app.members.invite('acme', 'cy@acme.test');
    expect(app.members.accept(second.id)).toMatchObject({ email: 'cy@acme.test', role: 'member' });
    expect(app.members.seatsUsed('acme')).toBe(2);
    expect(code(() => app.members.accept(second.id))).toBe('invalid_input');
  });

  it('keep the owner', () => {
    const { app } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test', 'team');
    app.members.accept(app.members.invite('acme', 'bo@acme.test').id);
    expect(code(() => app.members.remove('acme', 'ada@acme.test'))).toBe('forbidden');
    app.members.remove('acme', 'bo@acme.test');
    expect(app.members.list('acme').map((member) => member.email)).toEqual(['ada@acme.test']);
    expect(code(() => app.members.remove('acme', 'bo@acme.test'))).toBe('not_found');
  });
});

describe('plan features', () => {
  it('configure single sign-on on the business plan only, with an https issuer', () => {
    const { app } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test', 'team');
    app.createWorkspace('bolt', 'Bolt', 'bo@bolt.test', 'business');
    expect(code(() => app.sso.configure('acme', 'https://idp.acme.test'))).toBe('forbidden');
    expect(app.sso.configure('bolt', 'https://idp.bolt.test', true)).toEqual({
      workspaceId: 'bolt',
      issuer: 'https://idp.bolt.test/',
      enforced: true,
    });
    expect(code(() => app.sso.configure('bolt', 'http://idp.bolt.test'))).toBe('invalid_input');
    expect(code(() => app.sso.configure('bolt', 'idp'))).toBe('invalid_input');
    expect(app.sso.get('acme')).toBeNull();
  });

  it('export a business workspace’s data, archived projects included', () => {
    const { app } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test', 'team');
    app.createWorkspace('bolt', 'Bolt', 'bo@bolt.test', 'business');
    app.projects.archive(app.projects.create('bolt', 'Old').id);
    app.projects.create('bolt', 'New');
    expect(code(() => app.exporter.exportAll('acme'))).toBe('forbidden');
    const data = app.exporter.exportAll('bolt');
    expect(data.projects.map((project) => project.name)).toEqual(['New', 'Old']);
    expect(data.members).toHaveLength(1);
    expect(data.exportedAt).toBe('2026-10-19T12:00:00.000Z');
  });

  it('show the audit log on team and business, though every plan records it', () => {
    const { app } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test');
    expect(code(() => app.audit.read('acme'))).toBe('forbidden');
    app.changePlan('acme', 'team', 'ada@acme.test');
    expect(app.audit.read('acme').map((entry) => [entry.action, entry.target])).toEqual([
      ['workspace.created', 'free'],
      ['plan.changed', 'free → team'],
    ]);
    expect(code(() => app.changePlan('acme', 'gold', 'ada@acme.test'))).toBe('not_found');
    expect(app.workspaces.get('acme').planId).toBe('team');
  });
});

describe('usage', () => {
  it('reports what a workspace uses against its plan', () => {
    const { app } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test', 'team');
    app.projects.create('acme', 'Apollo');
    app.members.invite('acme', 'bo@acme.test');
    expect(app.usage('acme')).toEqual({
      workspaceId: 'acme',
      planId: 'team',
      features: ['audit_log'],
      projects: { used: 1, limit: 20 },
      seats: { used: 2, limit: 10 },
    });
  });
});
