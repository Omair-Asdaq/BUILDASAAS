import type { Role } from './roles.js';

export interface Principal {
  readonly kind: 'user' | 'team';
  readonly id: string;
}

export interface Grant {
  readonly resourceId: string;
  readonly principal: Principal;
  readonly role: Role;
}

/** `user:ana`, `team:design`: how a principal is named in keys and in audit text. */
export function principalKey(principal: Principal): string {
  return `${principal.kind}:${principal.id}`;
}

function samePrincipal(a: Principal, b: Principal): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/** At most one grant per principal per resource: granting again replaces the role. */
export class GrantStore {
  private grants: Grant[] = [];

  grant(resourceId: string, principal: Principal, role: Role): Grant {
    const grant = { resourceId, principal: { kind: principal.kind, id: principal.id }, role };
    const index = this.grants.findIndex(
      (existing) => existing.resourceId === resourceId && samePrincipal(existing.principal, principal),
    );
    if (index === -1) {
      this.grants.push(grant);
    } else {
      this.grants[index] = grant;
    }
    return grant;
  }

  revoke(resourceId: string, principal: Principal): boolean {
    const before = this.grants.length;
    this.grants = this.grants.filter(
      (grant) => !(grant.resourceId === resourceId && samePrincipal(grant.principal, principal)),
    );
    return this.grants.length < before;
  }

  /** The grants made directly on a resource, in the order they were made. */
  on(resourceId: string): Grant[] {
    return this.grants.filter((grant) => grant.resourceId === resourceId);
  }

  of(principal: Principal): Grant[] {
    return this.grants.filter((grant) => samePrincipal(grant.principal, principal));
  }

  removePrincipal(principal: Principal): number {
    const before = this.grants.length;
    this.grants = this.grants.filter((grant) => !samePrincipal(grant.principal, principal));
    return before - this.grants.length;
  }

  removeResource(resourceId: string): number {
    const before = this.grants.length;
    this.grants = this.grants.filter((grant) => grant.resourceId !== resourceId);
    return before - this.grants.length;
  }
}
