import { AuthzError } from '../errors.js';
import { checkId } from './ids.js';
import { checkPermissions, parsePermission, permits } from './permission.js';
import type { PermissionPattern } from './permission.js';

export interface Role {
  readonly name: string;
  readonly description: string;
  readonly permissions: readonly string[];
  /** Roles whose permissions this one also has. */
  readonly inherits: readonly string[];
}

export interface RoleInput {
  name: string;
  description?: string;
  permissions?: readonly string[];
  inherits?: readonly string[];
}

export class RoleCatalog {
  private readonly roles = new Map<string, Role>();

  /** Defines a role, or redefines one; inherited roles must exist and no role may end up inheriting itself. */
  define(input: RoleInput): Role {
    const name = checkId('role', input.name);
    const inherits = [...new Set(input.inherits ?? [])];
    for (const parent of inherits) {
      if (!this.roles.has(parent)) {
        throw new AuthzError('not_found', `role ${name} inherits unknown role ${parent}`);
      }
    }
    const role: Role = { name, description: input.description ?? '', permissions: checkPermissions(input.permissions ?? []), inherits };
    const previous = this.roles.get(name);
    this.roles.set(name, role);
    if (this.reaches(name, name)) {
      if (previous === undefined) {
        this.roles.delete(name);
      } else {
        this.roles.set(name, previous);
      }
      throw new AuthzError('cycle', `role ${name} would inherit itself`);
    }
    return role;
  }

  /** Whether `from` inherits `to`, through any chain of roles. */
  private reaches(from: string, to: string): boolean {
    const stack = [...(this.roles.get(from)?.inherits ?? [])];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const name = stack.pop() as string;
      if (name === to) {
        return true;
      }
      if (!seen.has(name)) {
        seen.add(name);
        stack.push(...(this.roles.get(name)?.inherits ?? []));
      }
    }
    return false;
  }

  get(name: string): Role {
    const role = this.roles.get(name);
    if (role === undefined) {
      throw new AuthzError('not_found', `no role ${name}`);
    }
    return role;
  }

  has(name: string): boolean {
    return this.roles.has(name);
  }

  list(): Role[] {
    return [...this.roles.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Removes a role no other role inherits; whether it is bound is the policy's concern. */
  remove(name: string): void {
    this.get(name);
    const heir = [...this.roles.values()].find((role) => role.inherits.includes(name));
    if (heir !== undefined) {
      throw new AuthzError('in_use', `role ${heir.name} inherits ${name}`);
    }
    this.roles.delete(name);
  }

  /** Every permission a role has, its own first, then inherited ones, each once. */
  permissionsOf(name: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const queue = [name];
    while (queue.length > 0) {
      const role = this.get(queue.shift() as string);
      if (seen.has(role.name)) {
        continue;
      }
      seen.add(role.name);
      for (const permission of role.permissions) {
        if (!out.includes(permission)) {
          out.push(permission);
        }
      }
      queue.push(...role.inherits);
    }
    return out;
  }

  patternsOf(name: string): PermissionPattern[] {
    return this.permissionsOf(name).map(parsePermission);
  }

  /** Whether a role allows `action` on a resource of `type`. */
  grants(name: string, type: string, action: string): boolean {
    return this.patternsOf(name).some((pattern) => permits(pattern, type, action));
  }
}
