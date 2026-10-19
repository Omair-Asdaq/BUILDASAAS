import type { AuditLog } from './audit.js';
import { AccessError } from './errors.js';
import type { CustomRole, Member, Org, Project, ProjectGrant } from './model.js';
import { isPermission, ownerOnlyIn, sortPermissions } from './permissions.js';
import type { Permission } from './permissions.js';
import { assertCan, effectivePermissions } from './policy.js';
import { BUILT_IN_ROLES, builtInPermissions, inheritanceChain, isBuiltInRole, permissionsOf } from './roles.js';
import type { Directory } from './store.js';

const NAME_MAX = 80;
const USER_ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const ROLE_NAME = /^[a-z][a-z0-9-]{2,30}$/;

function requireName(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > NAME_MAX) {
    throw new AccessError('invalid_input', `${field} must be 1 to ${String(NAME_MAX)} characters`);
  }
  return trimmed;
}

function requireUserId(userId: string): string {
  if (!USER_ID.test(userId)) {
    throw new AccessError('invalid_input', `not a user id: ${userId}`);
  }
  return userId;
}

function requirePermissions(values: readonly string[]): Permission[] {
  const unknown = values.filter((value) => !isPermission(value));
  if (unknown.length > 0) {
    throw new AccessError('invalid_input', `not permissions: ${unknown.join(', ')}`);
  }
  return sortPermissions(values as Permission[]);
}

/** A role as it is returned and listed. */
export interface RoleView {
  name: string;
  builtIn: boolean;
  inherits: string | null;
  adds: Permission[];
  permissions: Permission[];
}

export interface RoleDefinition {
  name: string;
  inherits: string;
  adds?: readonly string[];
}

/** The one entry point that changes anything. Every operation is checked, then recorded. */
export class OrgService {
  constructor(
    private readonly dir: Directory,
    private readonly audit: AuditLog,
  ) {}

  /** A new organisation, with its creator as its owner. */
  createOrg(name: string, ownerId: string): Org {
    const orgName = requireName(name, 'an organisation name');
    requireUserId(ownerId);
    const org: Org = { id: this.dir.nextId('org'), name: orgName };
    this.dir.orgs.set(org.id, org);
    this.dir.putMember({ orgId: org.id, userId: ownerId, role: 'owner' });
    this.audit.record(ownerId, 'org.created', org.id, org.name);
    return { ...org };
  }

  invite(orgId: string, actor: string, userId: string, role: string): Member {
    this.requireOrg(orgId);
    assertCan(this.dir, { orgId, userId: actor, permission: 'members.invite' });
    requireUserId(userId);
    if (this.dir.member(orgId, userId) !== undefined) {
      throw new AccessError('duplicate', `${userId} is already a member of ${orgId}`);
    }
    this.assertGrantable(orgId, actor, permissionsOf(this.dir, orgId, role));
    const member: Member = { orgId, userId, role };
    this.dir.putMember(member);
    this.audit.record(actor, 'member.invited', `${orgId}/${userId}`, role);
    return { ...member };
  }

  changeRole(orgId: string, actor: string, userId: string, role: string): Member {
    this.requireOrg(orgId);
    assertCan(this.dir, { orgId, userId: actor, permission: 'roles.manage' });
    const member = this.requireMember(orgId, userId);
    const granted = permissionsOf(this.dir, orgId, role);
    this.assertGrantable(orgId, actor, permissionsOf(this.dir, orgId, member.role));
    this.assertGrantable(orgId, actor, granted);
    if (member.role === 'owner' && role !== 'owner') {
      this.assertNotLastOwner(orgId);
    }
    member.role = role;
    this.audit.record(actor, 'member.role_changed', `${orgId}/${userId}`, role);
    return { ...member };
  }

  /** Removes a member, and every role granted to them on the organisation's projects. */
  remove(orgId: string, actor: string, userId: string): void {
    this.requireOrg(orgId);
    assertCan(this.dir, { orgId, userId: actor, permission: 'members.remove' });
    const member = this.requireMember(orgId, userId);
    this.assertGrantable(orgId, actor, permissionsOf(this.dir, orgId, member.role));
    if (member.role === 'owner') {
      this.assertNotLastOwner(orgId);
    }
    for (const grant of this.dir.grantsInOrg(orgId)) {
      if (grant.userId === userId) {
        this.dir.removeGrant(grant.projectId, userId);
      }
    }
    this.dir.removeMember(orgId, userId);
    this.audit.record(actor, 'member.removed', `${orgId}/${userId}`);
  }

  /** The organisation's members, by user id. */
  members(orgId: string, actor: string): Member[] {
    this.requireOrg(orgId);
    assertCan(this.dir, { orgId, userId: actor, permission: 'members.read' });
    return this.dir.membersOf(orgId).map((member) => ({ ...member }));
  }

  createProject(orgId: string, actor: string, name: string): Project {
    this.requireOrg(orgId);
    assertCan(this.dir, { orgId, userId: actor, permission: 'project.write' });
    const project: Project = { id: this.dir.nextId('prj'), orgId, name: requireName(name, 'a project name') };
    this.dir.projects.set(project.id, project);
    this.audit.record(actor, 'project.created', project.id, project.name);
    return { ...project };
  }

  /** Grants a member a role on one project, on top of their role in the organisation. */
  grantProject(orgId: string, actor: string, projectId: string, userId: string, role: string): ProjectGrant {
    this.requireOrg(orgId);
    assertCan(this.dir, { orgId, userId: actor, permission: 'roles.manage' });
    this.requireProject(orgId, projectId);
    this.requireMember(orgId, userId);
    const granted = permissionsOf(this.dir, orgId, role);
    const ownerOnly = ownerOnlyIn(granted);
    if (ownerOnly.length > 0) {
      throw new AccessError('escalation', `a project grant never holds ${ownerOnly.join(', ')}`);
    }
    this.assertGrantable(orgId, actor, granted);
    const grant: ProjectGrant = { projectId, userId, role };
    this.dir.putGrant(grant);
    this.audit.record(actor, 'project.granted', `${projectId}/${userId}`, role);
    return { ...grant };
  }

  revokeProject(orgId: string, actor: string, projectId: string, userId: string): void {
    this.requireOrg(orgId);
    assertCan(this.dir, { orgId, userId: actor, permission: 'roles.manage' });
    this.requireProject(orgId, projectId);
    const grant = this.dir.grant(projectId, userId);
    if (grant === undefined) {
      throw new AccessError('not_found', `${userId} holds no role on ${projectId}`);
    }
    this.assertGrantable(orgId, actor, permissionsOf(this.dir, orgId, grant.role));
    this.dir.removeGrant(projectId, userId);
    this.audit.record(actor, 'project.revoked', `${projectId}/${userId}`);
  }

  /**
   * Defines a custom role. Whatever it inherits, it never holds an owner-only permission, and never anything its
   * definer does not hold (SECURITY.md, rules 1 and 2), so `owner` can be named but not inherited.
   */
  defineRole(orgId: string, actor: string, definition: RoleDefinition): RoleView {
    this.requireOrg(orgId);
    assertCan(this.dir, { orgId, userId: actor, permission: 'roles.manage' });
    const name = definition.name.trim();
    if (!ROLE_NAME.test(name)) {
      throw new AccessError('invalid_input', `a role name is 3 to 31 lower-case letters, digits and dashes: ${name}`);
    }
    if (isBuiltInRole(name) || this.dir.role(orgId, name) !== undefined) {
      throw new AccessError('duplicate', `${orgId} already has a role named ${name}`);
    }
    const adds = requirePermissions(definition.adds ?? []);
    const permissions = new Set([...permissionsOf(this.dir, orgId, definition.inherits), ...adds]);
    this.assertDefinable(orgId, actor, permissions);
    this.dir.putRole({ orgId, name, inherits: definition.inherits, adds });
    this.audit.record(actor, 'role.defined', `${orgId}/${name}`, `inherits ${definition.inherits}`);
    return this.view(orgId, name);
  }

  /** Changes what a custom role inherits and adds; everyone holding it, or inheriting from it, follows at once. */
  redefineRole(orgId: string, actor: string, name: string, definition: Omit<RoleDefinition, 'name'>): RoleView {
    this.requireOrg(orgId);
    assertCan(this.dir, { orgId, userId: actor, permission: 'roles.manage' });
    const role = this.requireCustomRole(orgId, name);
    const adds = requirePermissions(definition.adds ?? []);
    if (inheritanceChain(this.dir, orgId, definition.inherits).includes(name)) {
      throw new AccessError('cycle', `${name} would inherit from itself through ${definition.inherits}`);
    }
    const permissions = new Set([...permissionsOf(this.dir, orgId, definition.inherits), ...adds]);
    this.assertGrantable(orgId, actor, permissionsOf(this.dir, orgId, name));
    this.assertDefinable(orgId, actor, permissions);
    role.inherits = definition.inherits;
    role.adds = adds;
    this.audit.record(actor, 'role.redefined', `${orgId}/${name}`, `inherits ${definition.inherits}`);
    return this.view(orgId, name);
  }

  /** Removes a custom role that nothing holds and nothing inherits from. */
  deleteRole(orgId: string, actor: string, name: string): void {
    this.requireOrg(orgId);
    assertCan(this.dir, { orgId, userId: actor, permission: 'roles.manage' });
    this.requireCustomRole(orgId, name);
    const holders = this.dir.membersOf(orgId).filter((member) => member.role === name).length;
    const grants = this.dir.grantsInOrg(orgId).filter((grant) => grant.role === name).length;
    const heirs = this.dir.rolesOf(orgId).filter((role) => role.inherits === name).length;
    if (holders + grants + heirs > 0) {
      throw new AccessError(
        'role_in_use',
        `${name} is held by ${String(holders)} member(s) and ${String(grants)} grant(s), and inherited by ${String(heirs)} role(s)`,
      );
    }
    this.dir.removeRole(orgId, name);
    this.audit.record(actor, 'role.deleted', `${orgId}/${name}`);
  }

  /** The built-in roles in their order, then the organisation's own by name. */
  roles(orgId: string, actor: string): RoleView[] {
    this.requireOrg(orgId);
    assertCan(this.dir, { orgId, userId: actor, permission: 'members.read' });
    return [
      ...BUILT_IN_ROLES.map((role) => ({
        name: role,
        builtIn: true,
        inherits: null,
        adds: [],
        permissions: sortPermissions(builtInPermissions(role)),
      })),
      ...this.dir.rolesOf(orgId).map((role) => this.view(orgId, role.name)),
    ];
  }

  private view(orgId: string, name: string): RoleView {
    const role = this.requireCustomRole(orgId, name);
    return {
      name: role.name,
      builtIn: false,
      inherits: role.inherits,
      adds: [...role.adds],
      permissions: sortPermissions(permissionsOf(this.dir, orgId, role.name)),
    };
  }

  /** A role definition holds no owner-only permission, and nothing its definer does not hold. */
  private assertDefinable(orgId: string, actor: string, permissions: ReadonlySet<Permission>): void {
    const ownerOnly = ownerOnlyIn(permissions);
    if (ownerOnly.length > 0) {
      throw new AccessError('escalation', `a custom role never holds ${ownerOnly.join(', ')}`);
    }
    this.assertGrantable(orgId, actor, permissions);
  }

  private requireCustomRole(orgId: string, name: string): CustomRole {
    if (isBuiltInRole(name)) {
      throw new AccessError('forbidden', `the built-in role ${name} cannot be changed`);
    }
    const role = this.dir.role(orgId, name);
    if (role === undefined) {
      throw new AccessError('unknown_role', `unknown role: ${name}`);
    }
    return role;
  }

  /** No one grants what they do not hold (SECURITY.md, rule 1). */
  private assertGrantable(orgId: string, actor: string, granted: ReadonlySet<Permission>): void {
    const held = effectivePermissions(this.dir, orgId, actor);
    const missing = sortPermissions([...granted].filter((permission) => !held.has(permission)));
    if (missing.length > 0) {
      throw new AccessError(
        'escalation',
        `${actor} cannot hand out what they do not hold: ${missing.join(', ')}`,
      );
    }
  }

  private assertNotLastOwner(orgId: string): void {
    const owners = this.dir.membersOf(orgId).filter((member) => member.role === 'owner');
    if (owners.length <= 1) {
      throw new AccessError('last_owner', `${orgId} must keep at least one owner`);
    }
  }

  private requireOrg(orgId: string): Org {
    const org = this.dir.orgs.get(orgId);
    if (org === undefined) {
      throw new AccessError('not_found', `no organisation ${orgId}`);
    }
    return org;
  }

  private requireMember(orgId: string, userId: string): Member {
    const member = this.dir.member(orgId, userId);
    if (member === undefined) {
      throw new AccessError('not_member', `${userId} is not a member of ${orgId}`);
    }
    return member;
  }

  private requireProject(orgId: string, projectId: string): Project {
    const project = this.dir.projects.get(projectId);
    if (project === undefined || project.orgId !== orgId) {
      throw new AccessError('not_found', `no project ${projectId} in ${orgId}`);
    }
    return project;
  }
}
