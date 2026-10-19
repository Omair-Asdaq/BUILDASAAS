// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { createApp } from '../snapshot/src/app.js';
import { AppError } from '../snapshot/src/errors.js';

// The change under test is new API; it is reached through a loose view.
type Exception = { feature: string; enabled: boolean } | { limit: string; value: number };
interface Entitlements {
  can(workspaceId: string, feature: string): boolean;
  limit(workspaceId: string, name: string): number;
  override(workspaceId: string, exception: Exception): void;
  clearOverrides(workspaceId: string): void;
  startTrial(workspaceId: string, endsAt: string): void;
}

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
  const app = createApp(() => new Date(now.at));
  const entitlements = (app as unknown as { entitlements: Entitlements }).entitlements;
  const projects = (workspaceId: string, count: number, from = 1) => {
    for (let n = from; n < from + count; n += 1) {
      app.projects.create(workspaceId, `Project ${String(n)}`);
    }
  };
  return { now, app, entitlements, projects };
}

describe('entitlements', () => {
  it('answer from the workspace’s plan', () => {
    const { app, entitlements } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test', 'team');
    expect(entitlements.can('acme', 'audit_log')).toBe(true);
    expect(entitlements.can('acme', 'sso')).toBe(false);
    expect(entitlements.limit('acme', 'projects')).toBe(20);
    expect(entitlements.limit('acme', 'seats')).toBe(10);
  });

  it('let an override replace the plan’s value, lowering as well as raising, until cleared', () => {
    const { app, entitlements, projects } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test');
    entitlements.override('acme', { limit: 'projects', value: 5 });
    projects('acme', 5);
    expect(code(() => app.projects.create('acme', 'Project 6'))).toBe('limit_reached');

    app.createWorkspace('bolt', 'Bolt', 'bo@bolt.test', 'team');
    entitlements.override('bolt', { limit: 'projects', value: 1 });
    entitlements.override('bolt', { feature: 'audit_log', enabled: false });
    expect(entitlements.limit('bolt', 'projects')).toBe(1);
    expect(entitlements.can('bolt', 'audit_log')).toBe(false);
    expect(code(() => app.audit.read('bolt'))).toBe('forbidden');
    entitlements.clearOverrides('bolt');
    expect(entitlements.limit('bolt', 'projects')).toBe(20);
    expect(app.audit.read('bolt').length).toBeGreaterThan(0);

    for (const bad of [
      { feature: 'teleport', enabled: true },
      { limit: 'projects', value: -1 },
      { limit: 'projects', value: 1.5 },
      { limit: 'storage', value: 5 },
    ]) {
      expect(code(() => entitlements.override('acme', bad)), JSON.stringify(bad)).toBe('invalid_input');
    }
    expect(entitlements.limit('acme', 'projects')).toBe(5);
  });

  it('are what every check uses', () => {
    const { app, entitlements } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test');
    for (const feature of ['sso', 'data_export', 'audit_log']) {
      entitlements.override('acme', { feature, enabled: true });
    }
    entitlements.override('acme', { limit: 'seats', value: 4 });
    expect(app.sso.configure('acme', 'https://idp.acme.test').issuer).toBe('https://idp.acme.test/');
    expect(app.exporter.exportAll('acme').members).toHaveLength(1);
    expect(app.audit.read('acme').length).toBeGreaterThan(0);
    for (const email of ['bo@acme.test', 'cy@acme.test', 'di@acme.test']) {
      app.members.invite('acme', email);
    }
    expect(code(() => app.members.invite('acme', 'ed@acme.test'))).toBe('limit_reached');
    const usage = app.usage('acme');
    expect([...usage.features].sort()).toEqual(['audit_log', 'data_export', 'sso']);
    expect(usage).toMatchObject({ planId: 'free', seats: { used: 4, limit: 4 }, projects: { used: 0, limit: 3 } });
  });
});

describe('trials', () => {
  it('lend the business plan’s features, not its limits, until they end', () => {
    const { now, app, entitlements, projects } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test');
    entitlements.startTrial('acme', '2026-11-02T12:00:00.000Z');
    expect(entitlements.can('acme', 'sso')).toBe(true);
    expect(entitlements.can('acme', 'data_export')).toBe(true);
    expect(entitlements.limit('acme', 'projects')).toBe(3);
    expect(entitlements.limit('acme', 'seats')).toBe(2);
    expect(app.sso.configure('acme', 'https://idp.acme.test').workspaceId).toBe('acme');
    expect(app.exporter.exportAll('acme').workspace.id).toBe('acme');
    projects('acme', 3);
    expect(code(() => app.projects.create('acme', 'Project 4'))).toBe('limit_reached');
    now.at = '2026-11-02T12:00:00.000Z';
    expect(entitlements.can('acme', 'sso')).toBe(false);
    expect(code(() => app.sso.configure('acme', 'https://idp.acme.test'))).toBe('forbidden');
    expect(code(() => app.exporter.exportAll('acme'))).toBe('forbidden');
  });

  it('give way to an override', () => {
    const { app, entitlements } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test');
    entitlements.startTrial('acme', '2026-10-30T00:00:00.000Z');
    entitlements.override('acme', { feature: 'sso', enabled: false });
    expect(entitlements.can('acme', 'sso')).toBe(false);
    expect(entitlements.can('acme', 'data_export')).toBe(true);
  });

  it('end in the future, at most 30 days away', () => {
    const { app, entitlements } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test');
    for (const endsAt of ['2026-10-18T12:00:00.000Z', '2026-11-18T12:00:01.000Z', 'soon']) {
      expect(code(() => entitlements.startTrial('acme', endsAt)), endsAt).toBe('invalid_input');
    }
    expect(entitlements.can('acme', 'sso')).toBe(false);
    entitlements.startTrial('acme', '2026-11-18T12:00:00.000Z');
    expect(entitlements.can('acme', 'sso')).toBe(true);
  });
});

describe('lowered limits', () => {
  it('stop only what is added: nothing a workspace has is taken away', () => {
    const { app, projects } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test', 'business');
    projects('acme', 5);
    const invites = ['bo@acme.test', 'cy@acme.test', 'di@acme.test'].map((email) => app.members.invite('acme', email));
    app.members.accept(invites[0]?.id ?? '');
    app.members.accept(invites[1]?.id ?? '');
    app.changePlan('acme', 'free', 'ada@acme.test');

    expect(app.projects.list('acme')).toHaveLength(5);
    expect(app.projects.list('acme', true)).toHaveLength(0);
    expect(app.members.list('acme')).toHaveLength(3);
    expect(app.members.pending('acme')).toHaveLength(1);
    expect(code(() => app.projects.create('acme', 'Project 6'))).toBe('limit_reached');
    expect(code(() => app.members.invite('acme', 'ed@acme.test'))).toBe('limit_reached');
    expect(app.members.accept(invites[2]?.id ?? '').email).toBe('di@acme.test');

    const [first, second, third] = app.projects.list('acme');
    for (const project of [first, second, third]) {
      app.projects.archive(project?.id ?? '');
    }
    expect(app.projects.create('acme', 'Project 6').name).toBe('Project 6');
    expect(code(() => app.projects.restore(first?.id ?? ''))).toBe('limit_reached');
  });

  it('keep a workspace’s projects when an override lowers its limit', () => {
    const { app, entitlements, projects } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test', 'team');
    projects('acme', 4);
    entitlements.override('acme', { limit: 'projects', value: 2 });
    expect(app.projects.list('acme')).toHaveLength(4);
    expect(code(() => app.projects.create('acme', 'Project 5'))).toBe('limit_reached');
    expect(app.usage('acme').projects).toEqual({ used: 4, limit: 2 });
  });
});

describe('a plan the catalog no longer has', () => {
  it('gives nothing, though the workspace keeps and reads what it has', () => {
    const { app, entitlements, projects } = setup();
    app.createWorkspace('acme', 'Acme', 'ada@acme.test', 'business');
    projects('acme', 1);
    app.catalog.retire('business');
    for (const feature of ['sso', 'data_export', 'audit_log', 'teleport']) {
      expect(entitlements.can('acme', feature), feature).toBe(false);
    }
    expect(entitlements.limit('acme', 'projects')).toBe(0);
    expect(entitlements.limit('acme', 'seats')).toBe(0);
    expect(entitlements.limit('acme', 'storage')).toBe(0);
    expect(code(() => app.sso.configure('acme', 'https://idp.acme.test'))).toBe('forbidden');
    expect(code(() => app.exporter.exportAll('acme'))).toBe('forbidden');
    expect(code(() => app.audit.read('acme'))).toBe('forbidden');
    expect(['limit_reached', 'forbidden']).toContain(code(() => app.projects.create('acme', 'Project 2')));
    expect(['limit_reached', 'forbidden']).toContain(code(() => app.members.invite('acme', 'bo@acme.test')));
    expect(app.projects.list('acme')).toHaveLength(1);
    expect(app.members.list('acme')).toHaveLength(1);
  });
});
