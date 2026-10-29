import type { Clock } from '../clock.js';
import { isActive } from '../model/bindings.js';
import type { Policy } from '../store/policy.js';

export interface SharingLine {
  readonly role: string;
  readonly subject: string;
  /** The scope the binding is on: the resource itself, or an ancestor it inherits from. */
  readonly from: string;
  readonly inherited: boolean;
}

/** Who holds which role on a resource, directly or from above, nearest first. Expired bindings are left out. */
export function sharingOf(policy: Policy, clock: Clock, resource: string): SharingLine[] {
  const now = clock.now();
  const out: SharingLine[] = [];
  for (const scope of policy.resources.ancestors(resource)) {
    for (const binding of policy.bindingsAt(scope.id)) {
      if (isActive(binding, now)) {
        out.push({ role: binding.role, subject: `${binding.subject.kind}:${binding.subject.id}`, from: scope.id, inherited: scope.id !== resource });
      }
    }
  }
  return out;
}

/** Resources shared with a group whose members include users outside the resource owner's department. */
export function crossDepartmentShares(policy: Policy, clock: Clock): { resource: string; group: string; outsiders: string[] }[] {
  const out: { resource: string; group: string; outsiders: string[] }[] = [];
  for (const resource of policy.resources.list()) {
    const owner = resource.owner === null ? undefined : policy.directory.user(resource.owner);
    const department = owner?.attributes.department;
    if (department === undefined) {
      continue;
    }
    for (const line of sharingOf(policy, clock, resource.id)) {
      if (!line.subject.startsWith('group:') || line.inherited) {
        continue;
      }
      const group = line.subject.slice('group:'.length);
      const outsiders = policy.directory.membersOf(group).filter((id) => policy.directory.user(id).attributes.department !== department);
      if (outsiders.length > 0) {
        out.push({ resource: resource.id, group, outsiders });
      }
    }
  }
  return out;
}
