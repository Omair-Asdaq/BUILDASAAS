import { describe, expect, it } from 'vitest';

import { AuditLog } from './audit.js';
import { AccessError } from './errors.js';
import { OrgService } from './org.js';
import { PERMISSIONS, isPermission, sortPermissions } from './permissions.js';
import { can } from './policy.js';
import { accessMatrix, grantLines, whoCan } from './report.js';
import { BUILT_IN_ROLES, builtInPermissions } from './roles.js';
import { Directory } from './store.js';
import { TeamService } from './teams.js';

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

/** Acme: olga owns it, adam administers it, eve edits and vic views. */
function acme() {
  const dir = new Directory();
  const audit = new AuditLog();
  const service = new OrgService(dir, audit);
  const orgId = service.createOrg('Acme', 'olga').id;
  service.invite(orgId, 'olga', 'adam', 'admin');
  service.invite(orgId, 'adam', 'eve', 'editor');
  service.invite(orgId, 'adam', 'vic', 'viewer');
  return { dir, audit, service, orgId };
}

describe('the catalogue and the built-in roles', () => {
  it('lists permissions in catalogue order and knows its own', () => {
    expect(sortPermissions(['org.delete', 'project.read', 'project.read'])).toEqual([
      'project.read',
      'org.delete',
    ]);
    expect(isPermission('billing.read')).toBe(true);
    expect(isPermission('coffee.make')).toBe(false);
  });

  it('nests the built-in roles: each holds everything below it', () => {
    for (let index = 1; index < BUILT_IN_ROLES.length; index += 1) {
      const lower = builtInPermissions(BUILT_IN_ROLES[index - 1]!);
      const higher = builtInPermissions(BUILT_IN_ROLES[index]!);
      expect([...lower].every((permission) => higher.has(permission))).toBe(true);
      expect(higher.size).toBeGreaterThan(lower.size);
    }
    expect(builtInPermissions('owner').size).toBe(PERMISSIONS.length);
  });
});

describe('members', () => {
  it('makes an organisation’s creator its owner and lists members by user id', () => {
    const t = acme();
    expect(t.service.members(t.orgId, 'vic').map((member) => [member.userId, member.role])).toEqual([
      ['adam', 'admin'],
      ['eve', 'editor'],
      ['olga', 'owner'],
      ['vic', 'viewer'],
    ]);
    expect(code(() => t.service.members(t.orgId, 'mallory'))).toBe('not_member');
  });

  it('refuses an invite without the permission, for a member, or with a role that does not exist', () => {
    const t = acme();
    expect(code(() => t.service.invite(t.orgId, 'eve', 'zoe', 'viewer'))).toBe('forbidden');
    expect(code(() => t.service.invite(t.orgId, 'adam', 'vic', 'viewer'))).toBe('duplicate');
    expect(code(() => t.service.invite(t.orgId, 'adam', 'zoe', 'superuser'))).toBe('unknown_role');
    expect(code(() => t.service.invite(t.orgId, 'adam', 'Not An Id', 'viewer'))).toBe('invalid_input');
    expect(code(() => t.service.invite('org-99', 'adam', 'zoe', 'viewer'))).toBe('not_found');
  });

  it('never lets anyone hand out a role holding what they do not hold', () => {
    const t = acme();
    expect(code(() => t.service.invite(t.orgId, 'adam', 'zoe', 'owner'))).toBe('escalation');
    expect(t.service.invite(t.orgId, 'adam', 'zoe', 'admin').role).toBe('admin');
    expect(code(() => t.service.changeRole(t.orgId, 'adam', 'eve', 'owner'))).toBe('escalation');
  });

  it('changes a role, never for someone above the actor, and never the last owner away', () => {
    const t = acme();
    expect(t.service.changeRole(t.orgId, 'adam', 'vic', 'editor').role).toBe('editor');
    expect(code(() => t.service.changeRole(t.orgId, 'adam', 'olga', 'admin'))).toBe('escalation');
    expect(code(() => t.service.changeRole(t.orgId, 'olga', 'olga', 'admin'))).toBe('last_owner');
    t.service.changeRole(t.orgId, 'olga', 'adam', 'owner');
    expect(t.service.changeRole(t.orgId, 'olga', 'olga', 'admin').role).toBe('admin');
  });

  it('removes a member and their project grants, never someone above the actor or the last owner', () => {
    const t = acme();
    const site = t.service.createProject(t.orgId, 'eve', 'Website');
    t.service.grantProject(t.orgId, 'adam', site.id, 'vic', 'editor');
    t.service.remove(t.orgId, 'adam', 'vic');
    expect(grantLines(t.dir, t.orgId)).toEqual([]);
    expect(code(() => t.service.remove(t.orgId, 'adam', 'olga'))).toBe('escalation');
    expect(code(() => t.service.remove(t.orgId, 'olga', 'olga'))).toBe('last_owner');
    expect(code(() => t.service.remove(t.orgId, 'eve', 'adam'))).toBe('forbidden');
  });
});

describe('projects and what users can do', () => {
  it('adds a project grant’s permissions on that project only', () => {
    const t = acme();
    const site = t.service.createProject(t.orgId, 'eve', 'Website');
    const docs = t.service.createProject(t.orgId, 'eve', 'Docs');
    t.service.grantProject(t.orgId, 'adam', site.id, 'vic', 'editor');
    expect(can(t.dir, { orgId: t.orgId, userId: 'vic', permission: 'project.write', projectId: site.id })).toBe(
      true,
    );
    expect(can(t.dir, { orgId: t.orgId, userId: 'vic', permission: 'project.write', projectId: docs.id })).toBe(
      false,
    );
    expect(can(t.dir, { orgId: t.orgId, userId: 'vic', permission: 'project.write' })).toBe(false);
    expect(can(t.dir, { orgId: t.orgId, userId: 'mallory', permission: 'project.read' })).toBe(false);
  });

  it('never grants the owner role on a project, whoever asks', () => {
    const t = acme();
    const site = t.service.createProject(t.orgId, 'eve', 'Website');
    expect(code(() => t.service.grantProject(t.orgId, 'olga', site.id, 'vic', 'owner'))).toBe('escalation');
    expect(code(() => t.service.grantProject(t.orgId, 'adam', 'prj-99', 'vic', 'editor'))).toBe('not_found');
    expect(code(() => t.service.grantProject(t.orgId, 'adam', site.id, 'zoe', 'editor'))).toBe('not_member');
  });

  it('revokes a project grant', () => {
    const t = acme();
    const site = t.service.createProject(t.orgId, 'eve', 'Website');
    t.service.grantProject(t.orgId, 'adam', site.id, 'vic', 'editor');
    t.service.revokeProject(t.orgId, 'adam', site.id, 'vic');
    expect(can(t.dir, { orgId: t.orgId, userId: 'vic', permission: 'project.write', projectId: site.id })).toBe(
      false,
    );
    expect(code(() => t.service.revokeProject(t.orgId, 'adam', site.id, 'vic'))).toBe('not_found');
  });

  it('reports who can do what', () => {
    const t = acme();
    const site = t.service.createProject(t.orgId, 'eve', 'Website');
    t.service.grantProject(t.orgId, 'adam', site.id, 'vic', 'editor');
    expect(whoCan(t.dir, t.orgId, 'project.write')).toEqual(['adam', 'eve', 'olga']);
    expect(whoCan(t.dir, t.orgId, 'project.write', site.id)).toEqual(['adam', 'eve', 'olga', 'vic']);
    expect(whoCan(t.dir, t.orgId, 'org.delete')).toEqual(['olga']);
    expect(accessMatrix(t.dir, t.orgId).find((row) => row.userId === 'vic')).toEqual({
      userId: 'vic',
      role: 'viewer',
      permissions: ['project.read', 'members.read'],
    });
    expect(grantLines(t.dir, t.orgId)).toEqual([`${site.id}/vic: editor`]);
  });
});

describe('the audit log', () => {
  it('records every change with who made it', () => {
    const t = acme();
    t.service.changeRole(t.orgId, 'adam', 'vic', 'editor');
    expect(t.audit.entries().map((entry) => [entry.seq, entry.actor, entry.action])).toEqual([
      [1, 'olga', 'org.created'],
      [2, 'olga', 'member.invited'],
      [3, 'adam', 'member.invited'],
      [4, 'adam', 'member.invited'],
      [5, 'adam', 'member.role_changed'],
    ]);
    expect(t.audit.forTarget(`${t.orgId}/vic`).map((entry) => entry.detail)).toEqual(['viewer', 'editor']);
  });
});

describe('teams', () => {
  it('groups members and grants them a role on a project together, each grant checked', () => {
    const t = acme();
    const teams = new TeamService(t.dir, t.service, t.audit);
    const web = teams.create(t.orgId, 'adam', 'Web team');
    teams.addMember(t.orgId, 'adam', web.id, 'vic');
    teams.addMember(t.orgId, 'adam', web.id, 'eve');
    expect(teams.addMember(t.orgId, 'adam', web.id, 'vic').members).toEqual(['eve', 'vic']);
    const site = t.service.createProject(t.orgId, 'eve', 'Website');
    expect(teams.grantProject(t.orgId, 'adam', web.id, site.id, 'admin')).toEqual(['eve', 'vic']);
    expect(whoCan(t.dir, t.orgId, 'project.delete', site.id)).toEqual(['adam', 'eve', 'olga', 'vic']);
    expect(code(() => teams.grantProject(t.orgId, 'adam', web.id, site.id, 'owner'))).toBe('escalation');
    expect(code(() => teams.create(t.orgId, 'adam', 'web TEAM'))).toBe('duplicate');
    expect(code(() => teams.addMember(t.orgId, 'adam', web.id, 'zoe'))).toBe('not_member');
    expect(code(() => teams.create(t.orgId, 'vic', 'Docs'))).toBe('forbidden');
    expect(teams.removeMember(t.orgId, 'adam', web.id, 'eve').members).toEqual(['vic']);
    expect(teams.rename(t.orgId, 'adam', web.id, 'Website team').name).toBe('Website team');
    expect(teams.list(t.orgId).map((team) => team.name)).toEqual(['Website team']);
  });
});
