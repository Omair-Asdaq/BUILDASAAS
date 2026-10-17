import type { Attributes } from '../attributes.js';
import type { Clock } from '../clock.js';
import { AuthzError } from '../errors.js';
import type { Deny } from '../model/denies.js';
import type { Subject } from '../model/principals.js';
import { Policy } from '../store/policy.js';

/** A policy as JSON: everything needed to rebuild it, bindings with their ids and times. */
export interface PolicyDocument {
  readonly format: 'gatekeeper';
  readonly version: 1;
  readonly roles: readonly { name: string; description: string; permissions: readonly string[]; inherits: readonly string[] }[];
  readonly users: readonly { id: string; name: string; attributes: Attributes; disabled: boolean }[];
  readonly groups: readonly { id: string; name: string; members: readonly Subject[] }[];
  /** Parents before children. */
  readonly resources: readonly { id: string; type: string; parent: string | null; attributes: Attributes; owner: string | null }[];
  readonly bindings: readonly { id: string; role: string; subject: Subject; scope: string; expiresAt: number | null; condition?: string | null; createdAt: number }[];
  readonly denies?: readonly Deny[];
}

export function exportPolicy(policy: Policy): PolicyDocument {
  return {
    format: 'gatekeeper',
    version: 1,
    roles: policy.roles.list().map((role) => ({ name: role.name, description: role.description, permissions: [...role.permissions], inherits: [...role.inherits] })),
    users: policy.directory.users().map((user) => ({ id: user.id, name: user.name, attributes: user.attributes, disabled: user.disabled })),
    groups: policy.directory.groups().map((group) => ({ id: group.id, name: group.name, members: group.members.map((member) => ({ ...member })) })),
    resources: policy.resources.list().map((resource) => ({ id: resource.id, type: resource.type, parent: resource.parent, attributes: resource.attributes, owner: resource.owner })),
    bindings: policy.bindings().map((binding) => ({ ...binding, subject: { ...binding.subject } })),
    denies: policy.denies().map((deny) => ({ ...deny, subject: { ...deny.subject }, permissions: [...deny.permissions], except: deny.except.map((other) => ({ ...other })) })),
  };
}

/** Roles ordered so every role comes after the roles it inherits. */
function rolesInOrder(roles: PolicyDocument['roles']): PolicyDocument['roles'][number][] {
  const out: PolicyDocument['roles'][number][] = [];
  const placed = new Set<string>();
  let remaining = [...roles];
  while (remaining.length > 0) {
    const ready = remaining.filter((role) => role.inherits.every((parent) => placed.has(parent)));
    if (ready.length === 0) {
      throw new AuthzError('invalid_document', `roles ${remaining.map((role) => role.name).join(', ')} inherit unknown roles or each other`);
    }
    for (const role of ready) {
      out.push(role);
      placed.add(role.name);
    }
    remaining = remaining.filter((role) => !placed.has(role.name));
  }
  return out;
}

/** A policy rebuilt from a document. Anything that does not fit is refused, with the error that says why. */
export function importPolicy(document: PolicyDocument, clock: Clock): Policy {
  if (document?.format !== 'gatekeeper' || document.version !== 1) {
    throw new AuthzError('invalid_document', 'not a gatekeeper policy document this version can read');
  }
  const policy = new Policy(clock);
  for (const role of rolesInOrder(document.roles ?? [])) {
    policy.defineRole(role);
  }
  for (const user of document.users ?? []) {
    policy.addUser(user);
    if (user.disabled) {
      policy.setDisabled(user.id, true);
    }
  }
  for (const group of document.groups ?? []) {
    policy.addGroup(group);
  }
  for (const group of document.groups ?? []) {
    for (const member of group.members) {
      policy.addMember(group.id, member);
    }
  }
  for (const resource of document.resources ?? []) {
    policy.addResource(resource);
  }
  for (const binding of document.bindings ?? []) {
    policy.restoreBinding({ ...binding, subject: { ...binding.subject }, condition: binding.condition ?? null });
  }
  for (const deny of document.denies ?? []) {
    policy.restoreDeny({ ...deny, condition: deny.condition ?? null, except: deny.except ?? [] });
  }
  return policy;
}
