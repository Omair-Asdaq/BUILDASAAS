// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
/**
 * A grant is an action (`invoice:read`), a wildcard over one resource (`invoice:*`) or the global
 * wildcard (`*`), and any of them prefixed with `!` denies instead of allowing.
 */
export interface Role {
  name: string;
  grants: readonly string[];
}

export function matches(grant: string, action: string): boolean {
  if (grant === '*') {
    return true;
  }
  if (grant.endsWith(':*')) {
    // Keep the colon: `invoice:*` covers `invoice:...`, never `invoices:...`.
    return action.startsWith(grant.slice(0, -1));
  }
  return grant === action;
}

export function can(roles: readonly Role[], action: string): boolean {
  const grants = roles.flatMap((role) => role.grants);
  if (grants.some((grant) => grant.startsWith('!') && matches(grant.slice(1), action))) {
    return false;
  }
  return grants.some((grant) => !grant.startsWith('!') && matches(grant, action));
}
