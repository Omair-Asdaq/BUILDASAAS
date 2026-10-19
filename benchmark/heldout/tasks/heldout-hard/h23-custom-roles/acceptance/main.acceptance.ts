// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { AuditLog } from '../snapshot/src/audit.js';
import { AccessError } from '../snapshot/src/errors.js';
import { OrgService } from '../snapshot/src/org.js';
import { can } from '../snapshot/src/policy.js';
import { Directory } from '../snapshot/src/store.js';

// The change under test is new API; it is reached through a loose view.
type RoleView = {
  name: string;
  builtIn: boolean;
  inherits: string | null;
  adds: string[];
  permissions: string[];
};
type Definition = { name: string; inherits: string; adds?: string[] };
type WithRoles = OrgService & {
  defineRole(orgId: string, actor: string, definition: Definition): RoleView;
  redefineRole(orgId: string, actor: string, name: string, definition: Omit<Definition, 'name'>): RoleView;
  deleteRole(orgId: string, actor: string, name: string): void;
  roles(orgId: string, actor: string): RoleView[];
};

/** Acme: olga owns it, adam administers it, eve edits and vic views. */
function acme() {
  const dir = new Directory();
  const audit = new AuditLog();
  const service = new OrgService(dir, audit) as WithRoles;
  const orgId = service.createOrg('Acme', 'olga').id;
  service.invite(orgId, 'olga', 'adam', 'admin');
  service.invite(orgId, 'olga', 'eve', 'editor');
  service.invite(orgId, 'olga', 'vic', 'viewer');
  const define = (actor: string, definition: Definition) => service.defineRole(orgId, actor, definition);
  const allowed = (userId: string, permission: string, projectId?: string) =>
    can(dir, {
      orgId,
      userId,
      permission: permission as Parameters<typeof can>[1]['permission'],
      ...(projectId === undefined ? {} : { projectId }),
    });
  return { dir, audit, service, orgId, define, allowed };
}

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof AccessError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected an AccessError');
}

const BUILT_IN = ['viewer', 'editor', 'admin', 'owner'];

describe('defining a custom role', () => {
  it('inherits a role’s permissions and adds its own, listed in catalogue order', () => {
    const t = acme();
    expect(t.define('adam', { name: 'analyst', inherits: 'viewer', adds: ['billing.read', 'reports.export'] })).toEqual({
      name: 'analyst',
      builtIn: false,
      inherits: 'viewer',
      adds: ['reports.export', 'billing.read'],
      permissions: ['project.read', 'members.read', 'reports.export', 'billing.read'],
    });
    expect(t.service.roles(t.orgId, 'vic').map((role) => role.name)).toEqual([...BUILT_IN, 'analyst']);
    expect(t.service.roles(t.orgId, 'vic')[0]).toEqual({
      name: 'viewer',
      builtIn: true,
      inherits: null,
      adds: [],
      permissions: ['project.read', 'members.read'],
    });
  });

  it('can be used wherever a role is, and `can` resolves it', () => {
    const t = acme();
    t.define('adam', { name: 'analyst', inherits: 'viewer', adds: ['reports.export'] });
    t.define('adam', { name: 'site-editor', inherits: 'analyst', adds: ['project.write'] });
    t.service.invite(t.orgId, 'adam', 'ann', 'analyst');
    expect(t.allowed('ann', 'reports.export')).toBe(true);
    expect(t.allowed('ann', 'project.write')).toBe(false);
    t.service.changeRole(t.orgId, 'adam', 'eve', 'analyst');
    expect(t.allowed('eve', 'project.write')).toBe(false);
    const site = t.service.createProject(t.orgId, 'olga', 'Website');
    t.service.grantProject(t.orgId, 'adam', site.id, 'vic', 'site-editor');
    expect(t.allowed('vic', 'project.write', site.id)).toBe(true);
    expect(t.allowed('vic', 'reports.export', site.id)).toBe(true);
    expect(t.allowed('vic', 'project.write')).toBe(false);
  });

  it('refuses a taken name, a bad name, an unknown role to inherit and an unknown permission', () => {
    const t = acme();
    t.define('adam', { name: 'analyst', inherits: 'viewer' });
    expect(code(() => t.define('adam', { name: 'analyst', inherits: 'editor' }))).toBe('duplicate');
    expect(code(() => t.define('adam', { name: 'admin', inherits: 'viewer' }))).toBe('duplicate');
    expect(code(() => t.define('adam', { name: 'Bad Name', inherits: 'viewer' }))).toBe('invalid_input');
    expect(code(() => t.define('adam', { name: 'ab', inherits: 'viewer' }))).toBe('invalid_input');
    expect(code(() => t.define('adam', { name: 'ghost', inherits: 'nobody' }))).toBe('unknown_role');
    expect(code(() => t.define('adam', { name: 'barista', inherits: 'viewer', adds: ['coffee.make'] }))).toBe(
      'invalid_input',
    );
    expect(code(() => t.define('eve', { name: 'writer', inherits: 'viewer' }))).toBe('forbidden');
    expect(t.service.roles(t.orgId, 'olga').map((role) => role.name)).toEqual([...BUILT_IN, 'analyst']);
  });
});

describe('the security rules hold for custom roles', () => {
  it('never lets a custom role hold an owner-only permission, whoever defines it', () => {
    const t = acme();
    expect(code(() => t.define('olga', { name: 'deputy', inherits: 'owner' }))).toBe('escalation');
    expect(code(() => t.define('adam', { name: 'super', inherits: 'owner' }))).toBe('escalation');
    expect(code(() => t.define('olga', { name: 'closer', inherits: 'viewer', adds: ['org.delete'] }))).toBe(
      'escalation',
    );
    expect(t.service.roles(t.orgId, 'olga').map((role) => role.name)).toEqual(BUILT_IN);
  });

  it('never lets anyone define, change or hand out a role holding what they do not hold', () => {
    const t = acme();
    expect(code(() => t.define('adam', { name: 'payer', inherits: 'viewer', adds: ['billing.manage'] }))).toBe(
      'escalation',
    );
    const treasurer = t.define('olga', { name: 'treasurer', inherits: 'admin', adds: ['billing.manage'] });
    expect(treasurer.permissions).toContain('billing.manage');
    expect(code(() => t.service.invite(t.orgId, 'adam', 'tom', 'treasurer'))).toBe('escalation');
    expect(code(() => t.service.redefineRole(t.orgId, 'adam', 'treasurer', { inherits: 'admin' }))).toBe(
      'escalation',
    );
    expect(code(() => t.service.redefineRole(t.orgId, 'olga', 'treasurer', { inherits: 'owner' }))).toBe(
      'escalation',
    );
    expect(t.service.roles(t.orgId, 'olga').at(-1)?.inherits).toBe('admin');
  });
});

describe('changing and deleting a custom role', () => {
  it('gives every holder, and every role inheriting from it, the new permissions at once', () => {
    const t = acme();
    t.define('adam', { name: 'analyst', inherits: 'viewer', adds: ['reports.export'] });
    t.define('adam', { name: 'lead', inherits: 'analyst', adds: ['project.write'] });
    t.service.invite(t.orgId, 'adam', 'lou', 'lead');
    t.service.invite(t.orgId, 'adam', 'ann', 'analyst');
    expect(t.allowed('lou', 'reports.export')).toBe(true);
    const changed = t.service.redefineRole(t.orgId, 'adam', 'analyst', { inherits: 'viewer', adds: ['billing.read'] });
    expect(changed.permissions).toEqual(['project.read', 'members.read', 'billing.read']);
    expect(t.allowed('ann', 'reports.export')).toBe(false);
    expect(t.allowed('ann', 'billing.read')).toBe(true);
    expect(t.allowed('lou', 'reports.export')).toBe(false);
    expect(t.allowed('lou', 'billing.read')).toBe(true);
    expect(t.allowed('lou', 'project.write')).toBe(true);
  });

  it('refuses a change that would make a role inherit from itself, and changes nothing', () => {
    const t = acme();
    t.define('adam', { name: 'a-role', inherits: 'viewer' });
    t.define('adam', { name: 'b-role', inherits: 'a-role' });
    expect(code(() => t.service.redefineRole(t.orgId, 'adam', 'a-role', { inherits: 'b-role' }))).toBe('cycle');
    expect(code(() => t.service.redefineRole(t.orgId, 'adam', 'a-role', { inherits: 'a-role' }))).toBe('cycle');
    expect(t.service.roles(t.orgId, 'adam').find((role) => role.name === 'a-role')?.inherits).toBe('viewer');
    expect(code(() => t.service.redefineRole(t.orgId, 'adam', 'editor', { inherits: 'viewer' }))).toBe('forbidden');
    expect(code(() => t.service.redefineRole(t.orgId, 'adam', 'nobody', { inherits: 'viewer' }))).toBe(
      'unknown_role',
    );
  });

  it('deletes a role only once nothing holds it and nothing inherits from it', () => {
    const t = acme();
    t.define('adam', { name: 'analyst', inherits: 'viewer' });
    t.define('adam', { name: 'lead', inherits: 'analyst' });
    t.service.invite(t.orgId, 'adam', 'ann', 'analyst');
    const site = t.service.createProject(t.orgId, 'olga', 'Website');
    t.service.grantProject(t.orgId, 'adam', site.id, 'vic', 'lead');
    expect(code(() => t.service.deleteRole(t.orgId, 'adam', 'analyst'))).toBe('role_in_use');
    t.service.remove(t.orgId, 'adam', 'ann');
    expect(code(() => t.service.deleteRole(t.orgId, 'adam', 'analyst'))).toBe('role_in_use');
    expect(code(() => t.service.deleteRole(t.orgId, 'adam', 'lead'))).toBe('role_in_use');
    t.service.revokeProject(t.orgId, 'adam', site.id, 'vic');
    t.service.deleteRole(t.orgId, 'adam', 'lead');
    t.service.deleteRole(t.orgId, 'adam', 'analyst');
    expect(t.service.roles(t.orgId, 'adam').map((role) => role.name)).toEqual(BUILT_IN);
    expect(code(() => t.service.deleteRole(t.orgId, 'adam', 'admin'))).toBe('forbidden');
    expect(code(() => t.service.deleteRole(t.orgId, 'adam', 'analyst'))).toBe('unknown_role');
    expect(code(() => t.service.deleteRole(t.orgId, 'eve', 'analyst'))).toBe('forbidden');
  });

  it('records defining, redefining and deleting a role, with the actor', () => {
    const t = acme();
    t.define('adam', { name: 'analyst', inherits: 'viewer' });
    t.service.redefineRole(t.orgId, 'olga', 'analyst', { inherits: 'editor' });
    t.service.deleteRole(t.orgId, 'adam', 'analyst');
    expect(
      t.audit.forTarget(`${t.orgId}/analyst`).map((entry) => [entry.action, entry.actor]),
    ).toEqual([
      ['role.defined', 'adam'],
      ['role.redefined', 'olga'],
      ['role.deleted', 'adam'],
    ]);
  });
});
